+++
title = "PostgreSQL Patroni HA 클러스터 노드 장애 분석 및 patronictl reinit 복구기"
date = 2026-12-16
description = "PostgreSQL·Patroni 고가용성 클러스터에서 데이터 디렉터리 소유권 오류와 타임라인 불일치로 이탈한 레플리카 노드를 pg_controldata와 patronictl reinit으로 복구한 과정을 정리한다."
draft = false

[taxonomies]
categories = ["Infrastructure"]
tags = ["PostgreSQL", "Patroni", "HA", "Linux", "Troubleshooting"]
authors = ["cocoparoma"]

[extra]
toc = true
+++

## 배경 및 장애 증상

PostgreSQL과 Patroni 조합으로 3노드 고가용성(HA) 클러스터(Leader 1, Replica 2)를 운영하던 중, 레플리카 노드 한 대(`pg-node03`)가 클러스터에서 이탈한 뒤 자동으로 재합류하지 못하는 현상이 발생했다.

클러스터 상태를 조회해 보면 리더(`pg-node01`)와 정상 레플리카(`pg-node02`)는 `running` / `streaming` 상태를 유지하고 있었지만, `pg-node03`만 `start failed` 또는 `stopped` 상태로 남아 복제가 끊어져 있었다.

```bash
patronictl -c /etc/patroni/patroni.yml list
```

```text
+---------------+-----------+-------------+--------------+---------+----+-----------+
| Cluster       | Member    | Host        | Role         | State   | TL | Lag in MB |
+---------------+-----------+-------------+--------------+---------+----+-----------+
| pg-ha-cluster | pg-node01 | 192.0.2.11  | Leader       | running |  4 |           |
| pg-ha-cluster | pg-node02 | 192.0.2.12  | Sync Standby | running |  4 |         0 |
| pg-ha-cluster | pg-node03 | 192.0.2.13  | Replica      | stopped |    |   unknown |
+---------------+-----------+-------------+--------------+---------+----+-----------+
```

> [!NOTE]
> 본 글은 온프레미스 Linux 환경에서 PostgreSQL·Patroni 클러스터를 운영하며 겪은 트러블슈팅 경험을 바탕으로 작성했으며, 클러스터명·호스트명·IP·경로는 모두 일반화된 예시로 비식별화했다.

## 원인 추적: 로그와 `pg_controldata` 교차 분석

Patroni 장애는 단순히 데몬만 재시작해서 해결되는 경우보다, **스토리지 권한 문제**나 **타임라인(Timeline)·WAL 분기**가 얽혀 있는 경우가 많다. 세 단계로 나누어 원인을 좁혀 나갔다.

### 1. Patroni 및 PostgreSQL 로그 확인 (디렉터리 소유권 오염)

먼저 `systemd` 저널 로그와 PostgreSQL 서버 로그를 확인했다.

```bash
sudo journalctl -u patroni -n 100 --no-pager
tail -n 100 /var/lib/pgsql/data/log/postgresql-*.log
```

로그를 확인해 보니 첫 번째 원인은 **데이터 디렉터리(`PGDATA`) 소유권 불일치**였다.

```text
FATAL:  data directory "/var/lib/pgsql/data" has wrong ownership
HINT:   The server must be started by the user that owns the data directory.
```

점검이나 수동 기동 과정에서 `root` 계정으로 프로세스 또는 관련 명령어를 실행하면서, `/var/lib/pgsql/data` 내부 일부 파일과 로그·PID 경로의 소유권이 전용 DB 계정(`postgres`)이 아닌 `root`로 변경되어 있었다. 이후 Patroni가 `postgres` 권한으로 PostgreSQL을 기동하려다 권한 거부(`Permission denied`)로 반복 실패한 것이다.

### 2. 소유권 복구 후 드러난 두 번째 원인 (타임라인 불일치)

소유권을 바로잡고 Patroni를 다시 기동하자 권한 오류는 사라졌지만, 이번에는 스트리밍 복제 연결 단계에서 다른 오류가 발생했다.

```text
FATAL:  could not receive data from WAL stream: ERROR:  requested timeline 3 does not contain minimum recovery point ... on timeline 4
```

리더 노드는 이미 새로운 타임라인(`TL 4`)으로 승격되어 트랜잭션을 처리하고 있는데, 이탈했던 `pg-node03`의 로컬 데이터 디렉터리는 이전 타임라인(`TL 3`)의 체크포인트 상태에 머물러 있어 WAL 스트림을 그대로 이어받을 수 없는 상태였다.

### 3. `pg_controldata` 및 `patroni.yml` 설정 대조

장애 노드의 실제 메타데이터 상태를 확인하기 위해 `pg_controldata`로 제어 파일(`pg_control`)을 조회했다.

```bash
su - postgres -c "/usr/pgsql-16/bin/pg_controldata -D /var/lib/pgsql/data" | grep -E "Database cluster state|TimeLineID|Latest checkpoint location"
```

```text
Database cluster state:               shut down in recovery
Latest checkpoint location:           0/1A000028
Latest checkpoint's TimeLineID:       3
```

리더 노드(`TimeLineID: 4`)와 체크포인트 타임라인이 어긋나 있는 것이 명확히 확인되었다. 아울러 `/etc/patroni/patroni.yml`에서 클러스터 식별자인 `scope` 값, `data_dir` 경로, `connect_address` 설정이 다른 노드들과 일치하는지도 함께 점검했다.

> [!IMPORTANT]
> 타임라인이 분기되고 필요한 WAL 세그먼트까지 이미 정리된 레플리카 노드는 수동으로 WAL을 끼워 맞추려 하기보다, **리더 노드의 최신 데이터 스냅샷으로 재초기화(`patronictl reinit`)**하는 것이 가장 깔끔하고 안전하다.

## 단계별 복구 절차

### 1단계: 서비스 중지 및 데이터 디렉터리 소유권·권한 복구

먼저 장애 노드의 Patroni 서비스를 중지한 뒤, 데이터 디렉터리와 관련 경로의 소유권과 접근 권한을 표준 상태로 되돌린다.

```bash
# 1. 장애 노드의 Patroni 데몬 중지
sudo systemctl stop patroni

# 2. 데이터 디렉터리 및 로그 경로 소유권 복구
sudo chown -R postgres:postgres /var/lib/pgsql/data

# 3. PostgreSQL 필수 디렉터리 권한(700) 적용
sudo chmod 700 /var/lib/pgsql/data
```

> [!CAUTION]
> PostgreSQL은 보안상 데이터 디렉터리(`PGDATA`) 권한이 `0700`(또는 `0750`)이 아니면 기동을 거부한다. `chown` 이후 반드시 `chmod 700`까지 함께 확인해야 한다.

### 2단계: 전용 DB 계정 전환 후 `patronictl reinit` 실행

소유권 오염이 재발하지 않도록 반드시 `postgres` 계정으로 전환한 상태에서 `patronictl reinit`을 실행한다. `reinit`은 대상 노드의 기존 데이터 디렉터리를 정리한 뒤, 현재 리더 노드로부터 `pg_basebackup`을 수행해 클러스터에 다시 편입시킨다.

```bash
# 1. Patroni 서비스 기동
sudo systemctl start patroni

# 2. 전용 DB 계정(postgres)으로 재초기화 실행
su - postgres -c "patronictl -c /etc/patroni/patroni.yml reinit pg-ha-cluster pg-node03 --force"
```

> [!WARNING]
> `patronictl reinit <cluster_name> <member_name>` 실행 시 **두 번째 인자에 반드시 복구할 레플리카 노드명(`pg-node03`)**을 넣어야 한다. 또한 실행 직후 네트워크 대역폭과 리더 노드의 디스크 I/O가 증가하므로, 대용량 DB 환경이라면 트래픽이 몰리는 시간대를 피해서 진행하는 것이 좋다.

### 3단계: 클러스터 동기화 및 복제 지연(`Lag`) 검증

재초기화가 완료되면 `patronictl list`와 리더 노드의 `pg_stat_replication` 뷰를 조회해 모든 노드가 정상적으로 동기화되었는지 검증한다.

```bash
# 1. Patroni 클러스터 멤버 상태 및 Lag 확인
su - postgres -c "patronictl -c /etc/patroni/patroni.yml list"
```

```text
+---------------+-----------+-------------+--------------+-----------+----+-----------+
| Cluster       | Member    | Host        | Role         | State     | TL | Lag in MB |
+---------------+-----------+-------------+--------------+-----------+----+-----------+
| pg-ha-cluster | pg-node01 | 192.0.2.11  | Leader       | running   |  4 |           |
| pg-ha-cluster | pg-node02 | 192.0.2.12  | Sync Standby | running   |  4 |         0 |
| pg-ha-cluster | pg-node03 | 192.0.2.13  | Replica      | streaming |  4 |         0 |
+---------------+-----------+-------------+--------------+-----------+----+-----------+
```

```bash
# 2. 리더 노드에서 실제 WAL 스트리밍 세션 확인
su - postgres -c "psql -c 'SELECT application_name, client_addr, state, sync_state FROM pg_stat_replication;'"
```

`pg-node03`의 `Role`이 `Replica`, `State`가 `streaming`, `TL`이 `4`, `Lag in MB`가 `0`으로 올라온 것을 확인하면 복구가 완료된다.

## 점검 체크리스트 및 회고

```text
[ ] 장애 노드 데이터 디렉터리 소유권(postgres:postgres) 및 권한(700) 확인
[ ] patroni.yml 내 scope, data_dir, DCS(etcd/zookeeper) 연결 정보 일치 확인
[ ] pg_controldata로 타임라인 및 체크포인트 상태 사전 파악
[ ] 전용 DB 계정으로 patronictl reinit 수행
[ ] patronictl list 및 pg_stat_replication에서 streaming / Lag 0 확인
```

이번 장애를 통해 얻은 실무 교훈은 명확하다.

첫째, **Patroni 환경에서는 절대 `root` 계정으로 `pg_ctl`이나 DB 바이너리를 직접 다루지 말아야 한다.** 잠깐의 수동 기동 테스트가 데이터 디렉터리 소유권을 오염시켜 정상적인 자동 페일오버와 복구를 가로막는 원인이 된다.

둘째, **복구가 안 될 때는 로그와 `pg_controldata`로 '권한 문제'와 '타임라인 분기'를 분리해서 봐야 한다.** 권한만 고치면 붙을 상태인지, `patronictl reinit`으로 깨끗하게 재동기화해야 할 상태인지를 먼저 판단하면 불필요한 삽질을 크게 줄일 수 있다.