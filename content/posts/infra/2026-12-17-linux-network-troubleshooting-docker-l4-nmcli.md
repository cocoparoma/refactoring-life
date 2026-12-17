+++
title = "폐쇄망 Linux 서버 네트워크 장애 트러블슈팅 3가지: Docker 서브넷 충돌, L4 VIP, nmcli DNS"
date = 2026-12-17
description = "온프레미스 폐쇄망 운영 환경에서 직접 겪은 Docker Compose 서브넷 충돌 라우팅 단절 복구, L4 VIP 통신 장애 점검(ARP·SNAT·방화벽), 그리고 nmcli 기반 무중단 DNS 반영 트러블슈팅을 정리한다."
draft = false

[taxonomies]
categories = ["Infrastructure"]
tags = ["Linux", "Network", "Docker", "nmcli", "Troubleshooting"]
authors = ["cocoparoma"]

[extra]
toc = true
+++

## 배경: 폐쇄망 네트워크 작업이 까다로운 이유

온프레미스 폐쇄망 환경에서는 `ping`이나 SSH 한 번이 끊겨도 원격에서 되돌릴 방법이 마땅치 않다. 컨테이너 네트워크 설정 하나가 사내 대역과 겹쳐 호스트 라우팅이 통째로 날아가기도 하고, L4 VIP 뒤단 서버에서 응답 패킷이 돌아오지 않아 방화벽과 SNAT 설정을 한참 헤매기도 한다.

본 글에서는 실제 운영 환경에서 마주쳤던 **네트워크·라우팅 관련 트러블슈팅 사례 3가지**를 증상, 원인, 복구 명령어, 재발 방지 대책 순으로 정리한다.

> [!NOTE]
> 보안 준수를 위해 본문의 모든 호스트명, 인터페이스명, IP 대역, 서비스명은 RFC 5737(`192.0.2.0/24`, `198.51.100.0/24`) 및 일반 사설 대역 예시로 비식별화했다.

## 사례 1: Docker Compose 서브넷 충돌로 인한 호스트 라우팅 단절

### 증상과 원인

컨테이너 기반 서비스를 `docker compose up -d`로 기동한 직후, **해당 서버의 원격 SSH 세션이 끊기고 ICMP 응답까지 사라지는 장애**가 발생했다.

원인은 Docker의 기본 브리지 네트워크 자동 할당 동작에 있다. `compose.yaml`에 네트워크 대역을 명시하지 않으면 Docker는 내부적으로 `172.17.0.0/16`부터 `172.31.0.0/16`, `192.168.0.0/20` 같은 사설 대역을 순차 할당한다. 이때 새로 생성된 브리지 네트워크(`br-xxxx`)가 **사내 폐쇄망의 실제 서버·게이트웨이 대역과 겹치면**, 리눅스 커널 라우팅 테이블에 더 구체적인 프리픽스(Longest Prefix Match)가 추가되면서 응답 패킷이 물리 NIC(`ens3`) 대신 Docker 브리지로 빨려 들어간다.

### 현장 콘솔(KVM) 복구 절차

원격 SSH가 불가능하므로 IDC 현장 물리 콘솔(또는 BMC/iLO 원격 콘솔)로 직접 접속해 상태를 확인하고 복구한다.

```bash
# 1. 현재 라우팅 테이블에서 사내 대역과 겹치는 Docker 브리지 경로 확인
ip route show
docker network ls

# 2. Docker(또는 컨테이너 서비스) 중지 및 문제 네트워크 확인
sudo systemctl stop docker
# 필요 시 남아 있는 브리지 인터페이스 및 잘못된 라우팅 수동 제거
sudo ip route del 172.20.0.0/16 dev br-example123
sudo ip link delete br-example123
```

라우팅이 복구되어 SSH와 게이트웨이 통신이 살아났다면, 동일 장애가 재발하지 않도록 **Docker 데몬의 기본 주소 풀을 사내에서 절대 쓰지 않는 대역으로 고정**하고 `compose.yaml`에도 서브넷을 명시한다.

```json
// /etc/docker/daemon.json
{
  "default-address-pools": [
    {
      "base": "10.250.0.0/16",
      "size": 24
    }
  ]
}
```

```yaml
# compose.yaml 예시
networks:
  app-net:
    driver: bridge
    ipam:
      config:
        - subnet: 10.250.10.0/24
```

설정을 반영하고 Docker 데몬을 재시작한 뒤 라우팅 테이블을 교차 검증한다.

```bash
sudo systemctl start docker
ip route show
ip route get 198.51.100.10   # 실제 원격 관리 대역이 물리 NIC(ens3)로 나가는지 확인
```

> [!CAUTION]
> 폐쇄망에서 Docker 또는 Podman을 새로 올릴 때는 반드시 네트워크 담당자에게 **미사용 IP 대역을 먼저 할당받아 `/etc/docker/daemon.json`에 등록**한 뒤 컨테이너를 기동해야 한다. 이미 사내 대역과 충돌한 상태에서 데몬을 다시 켜면 SSH가 또 끊어진다.

## 사례 2: L4 VIP 통신 장애 점검 (ARP · SNAT · 방화벽)

### 증상

서버 내부에서 로컬 포트(`curl http://127.0.0.1:8080/health`)는 정상 응답하고, 각 서버의 실제 IP(Real IP)로 직접 붙어도 통신이 잘 되는데 **L4 로드밸런서의 VIP(`192.0.2.100:443`)를 경유할 때만 타임아웃**이 발생하는 경우가 자주 생긴다.

이런 문제는 크게 세 지점에서 갈린다. 무작정 방화벽 팀에 문의하기 전에 서버 단에서 아래 순서대로 좁혀 가는 것이 훨씬 빠르다.

### 1. L2/L3 이웃 테이블(`ip neigh`)과 경로 확인

먼저 서버에서 L4 VIP나 게이트웨이로 향하는 ARP 해석이 정상인지, 어떤 인터페이스로 패킷이 빠져나가는지 확인한다.

```bash
# VIP로 향하는 라우팅 경로 확인
ip route get 192.0.2.100

# ARP / 이웃 캐시에서 FAILED 또는 INCOMPLETE 상태 확인
ip neigh show
```

`ip neigh show` 결과에 게이트웨이나 동일 서브넷 대상이 `FAILED`로 찍혀 있다면 상위 스위치/VLAN 태깅 또는 L4 인터페이스 링크 문제를 먼저 의심해야 한다.

### 2. 포트·방화벽·TCP 핸드셰이크 구간 검증

클라이언트/호출 서버와 대상 서버 양쪽에서 실제 패킷이 도달하는지 확인한다.

```bash
# 대상 서버: 포트 리스닝 상태 및 바인딩 주소(0.0.0.0 vs 127.0.0.1) 확인
ss -tulnp | grep 8080

# 호출 서버: 타임아웃을 짧게 잡아 포트 연결 여부 테스트
nc -zv -w 3 192.0.2.100 443

# 대상 서버: VIP 또는 클라이언트 IP에서 실제 SYN 패킷이 도착하는지 캡처
sudo tcpdump -ni ens3 port 8080 -nn
```

판단 기준은 단순하다.

| `tcpdump` 관찰 결과 | 유력한 원인 | 우선 점검 대상 |
| :--- | :--- | :--- |
| SYN 패킷 자체가 안 보임 | 방화벽 차단, L4 헬스체크 실패, 경로 불일치 | 중간 방화벽 정책, L4 VIP 멤버 상태 |
| SYN은 들어오고 SYN-ACK도 나가는데 연결 실패 | **비대칭 라우팅(Asymmetric Routing)** 또는 SNAT 미적용 | L4 SNAT(Full-NAT) 설정, 서버 Default Gateway |
| SYN이 들어왔는데 RST 반환 | 프로세스 미기동 또는 루프백(`127.0.0.1`)만 바인딩 | `ss -tulnp`, 호스트 방화벽(`firewalld`) |

> [!TIP]
> 같은 대역에 있는 서버가 VIP를 호출하는 **헤어핀(Hairpin / Loopback) 통신**에서는 L4가 출발지 IP를 SNAT 처리하지 않으면, 대상 서버가 응답 패킷을 L4가 아닌 호출 서버로 직접 보내 버려 TCP 연결이 성립하지 않는다. 호출·수신 로그에서 출발지 IP가 실제 클라이언트 IP인지 L4 자체 IP인지 반드시 확인해야 한다.

### 3. 호스트 방화벽 및 SELinux 확인

```bash
# Rocky Linux / RHEL 계열 기준 방화벽 허용 포트 점검
sudo firewall-cmd --list-all

# 서비스 간 프록시·연결 거부 로그 확인
sudo ausearch -m avc -ts recent
```

## 사례 3: 운영 중인 Linux 서버의 DNS 변경 (`nmcli` 무중단 반영)

### 증상과 고민 포인트

운영 중인 Rocky Linux(NetworkManager) 서버에 내부 DNS 서버 주소를 새로 등록하려는데, `nmcli` 설정(`ipv4.dns`)에는 값이 들어가 있는데도 **`/etc/resolv.conf`에 반영되지 않는 현상**이 발생했다.

원인을 확인해 보니 DHCP 또는 자동 구성에서 내려주는 DNS를 무시하지 않고 있었고(`ipv4.ignore-auto-dns: no`), 그렇다고 운영 중인 서버에서 `nmcli connection up ens3`를 치기에는 순간적인 링크 순단이나 설정 오타로 인한 **원격 접속 영구 불통**이 걱정되는 상황이었다.

### 현재 네트워크 커넥션 및 DNS 상태 점검

먼저 활성 커넥션 이름과 DNS 관련 속성을 정확히 조회한다.

```bash
# 활성 커넥션명과 장치명 확인
nmcli -t -f NAME,DEVICE connection show --active

# DNS 및 자동 DNS 무시 옵션 점검
nmcli connection show ens3 | grep -iE "ipv4\.method|ipv4\.dns|ipv4\.ignore-auto-dns"
cat /etc/resolv.conf
```

### 서비스 순단을 피하는 반영 방법

운영 시간에 인터페이스를 내렸다 올리는 `nmcli connection up` 대신, 상황에 따라 아래 두 가지 순서를 고려할 수 있다.

```bash
# 1. 자동 DNS 무시 옵션 및 고정 DNS 설정
sudo nmcli connection modify ens3 ipv4.ignore-auto-dns yes
sudo nmcli connection modify ens3 ipv4.dns "192.0.2.53 192.0.2.54"

# 2. 인터페이스 전체 재시작 없이 변경 속성만 런타임에 적용
sudo nmcli device reapply ens3

# 3. 반영 결과 검증
cat /etc/resolv.conf
getent hosts internal-api.example.local
```

> [!WARNING]
> `nmcli device reapply`는 보통 IP나 게이트웨이를 건드리지 않고 DNS만 바꿀 때 세션을 유지한 채 반영되지만, 혹시 모를 설정 불일치에 대비해 **물리/BMC 콘솔 접근 경로가 살아 있는지 확인**하거나 점검 시간대에 수행하는 것이 안전하다. 또한 `/etc/resolv.conf`를 수동으로 직접 수정해 당장의 통신을 살렸더라도, 다음 재부팅이나 NetworkManager 리로드 시 덮어써질 수 있으므로 반드시 `nmcli` 프로파일에 영구 반영해 두어야 한다.

## 장애 예방 체크리스트

```text
[ ] 컨테이너(Docker/Podman) 도입 전 사내 미사용 대역을 daemon.json에 선고정
[ ] 네트워크 변경 전 ip route show, ip neigh show, nmcli 설정 백업
[ ] L4 VIP 통신 불가 시 로컬 → Real IP → VIP 순으로 구간 분리 테스트
[ ] tcpdump로 SYN/SYN-ACK 왕복 여부 확인 (SNAT·비대칭 라우팅 즉시 판별)
[ ] DNS 변경은 nmcli modify + device reapply 우선 검토 후 getent/dig로 최종 확인
[ ] 재부팅 또는 링크 순단이 우려되는 작업은 BMC/현장 콘솔 확보 후 실행
```

## 회고

인프라 네트워크 장애의 대부분은 복잡한 장비 결함보다 **커널 라우팅 우선순위, ARP/SNAT 경로, NetworkManager의 설정 반영 규칙**처럼 OS가 패킷을 다루는 기본 원리에서 비롯된다.

문제가 생겼을 때 감으로 재시작하기보다 `ip route` → `ip neigh` → `ss` → `tcpdump` 순서로 계층을 내려가며 확인하는 습관만 잡아도, 원격 접속이 막힌 폐쇄망 환경에서도 원인을 훨씬 빠르게 좁히고 안전하게 복구할 수 있다.
