+++
title = "폐쇄망 AI-OCR 서버 Podman Compose 메모리 부족 장애 및 aksusbd 라이선스 데몬 복구기"
date = 2026-12-17
description = "동일 호스트에서 AI-OCR VLM과 문서 파서 컨테이너가 공존할 때 발생한 메모리 부족·파싱 장애를 Podman Compose 중지, Sentinel LDK(aksusbd) 라이선스 데몬 재기동, 재부팅 영속성 점검 순서로 복구하고 예방하는 절차를 정리한다."
draft = false

[taxonomies]
categories = ["Infrastructure"]
tags = ["Podman", "Docker", "Linux", "aksusbd", "Troubleshooting"]
authors = ["cocoparoma"]

[extra]
toc = true
+++

## 배경 및 장애 상황

온프레미스 폐쇄망 Linux 서버 한 대에 **AI-OCR 엔진(VLM 포함)**과 **문서 파싱(Parser) 서비스**를 함께 올려 운영하는 개발·검증 환경에서는 메모리 관리가 곧 서비스 안정성과 직결된다.

어느 날 패치 적용과 동작 검증을 진행한 직후, **파싱 요청이 연쇄 실패하는 장애**가 발생했다. 원인을 짚어 보니 패치 검증을 위해 올려 두었던 **OCR VLM(Vision-Language Model) 서비스를 확인 후 내리지 않은 상태**에서 파서가 동시에 가동되면서, 시스템 메모리(RAM/VRAM)가 고갈된 것이 발단이었다.

단순히 컨테이너 하나만 재시작해서는 끝나지 않는 이유도 있었다. 상용 OCR·문서 엔진은 호스트 OS 레벨(`root`)에서 돌아가는 **Sentinel LDK/HASP 라이선스 데몬(`aksusbd`)**과 연동해 동작한다. 메모리 부족이나 비정상 종료로 컨테이너가 꼬였을 때는 **컨테이너 정지 → 라이선스 데몬 재기동 → 컨테이너 재기동 → 모델 로딩 대기** 순서를 정확히 밟아야 깔끔하게 정상화된다.

> [!NOTE]
> 본 글은 온프레미스 Linux 서버의 컨테이너·라이선스 데몬 장애 대응 경험을 일반화해 작성했으며, 계정명·서비스 경로·Compose 파일명·IP 등 민감 정보는 모두 비식별화했다.

## 장애 진단: 메모리·컨테이너·라이선스 계층별 점검

재기동 명령어부터 치기 전에, 먼저 증상이 **OOM/메모리 고갈**, **컨테이너 크래시**, **라이선스 세션 불일치** 중 어디에 걸려 있는지 확인한다.

### 1. 호스트 메모리·GPU VRAM 및 커널 OOM 로그 확인

```bash
# 시스템 RAM / Swap 여유량 확인
free -h

# GPU 서버인 경우 VRAM 점유 프로세스 확인
nvidia-smi

# 커널 OOM Killer 발생 이력 확인
sudo dmesg -T | grep -iE "oom|out of memory|killed process" | tail -n 20
```

`free -h`에서 가용 메모리(`available`)가 바닥나 있거나 `nvidia-smi`에서 내려야 할 VLM 프로세스가 VRAM을 계속 잡고 있다면, 파서 프로세스가 메모리 할당 실패 또는 OOM 종료로 파싱 오류를 뿜을 가능성이 크다.

### 2. Podman 컨테이너 상태 및 리소스 점유 확인

> [!IMPORTANT]
> Podman은 Docker(`dockerd`)와 달리 **중앙 데몬이 없는(Daemonless) 구조**라 사용자 UID별로 컨테이너 저장소와 상태가 완전히 분리된다. 컨테이너를 `appuser` 같은 전용 비루트(Rootless) 계정으로 띄웠다면, **`root`에서 `podman ps`를 실행해도 목록이 보이지 않는다.** 반드시 실제 기동 계정으로 전환해 확인해야 한다.

{% raw %}
```bash
# 컨테이너를 구동한 전용 계정으로 확인
podman ps -a --format "table {{.Names}}\t{{.Status}}\t{{.Ports}}"
podman stats --no-stream

# 최근 에러 로그 점검
podman logs --tail 100 <parser-container-name>
```
{% endraw %}

### 3. 호스트 라이선스 데몬(`aksusbd`) 상태 확인

Sentinel LDK/HASP 런타임(`aksusbd`)은 호스트에서 `root` 권한으로 구동되며 기본으로 **TCP/UDP 1947번 포트**를 사용한다. 컨테이너가 비정상 종료되면 데몬 측의 라이선스 세션·핸들이 깔끔히 정리되지 않거나 통신이 꼬일 수 있다.

```bash
# root 권한으로 데몬 상태 및 로그 점검
sudo systemctl status aksusbd --no-pager
sudo journalctl -u aksusbd -n 50 --no-pager

# 라이선스 매니저 포트(1947) 리스닝 확인
ss -tulnp | grep 1947

# 로컬 Sentinel Admin Control Center(ACC) 응답 확인
curl -sI http://localhost:1947 | head -n 5
```

## 단계별 복구 절차 (계정 분리 주의)

이 작업에서 가장 실수하기 쉬운 포인트는 **계정 전환 타이밍**이다. Compose 스택 제어는 **서비스 전용 계정(`appuser`)**으로, `aksusbd` 데몬 재시작은 **`root` 계정**으로 정확히 나누어 실행한다.

```text
[1단계] 서비스 계정 (appuser) : podman compose -f <yml> down   (기존 세션·메모리 완전 해제)
[2단계] 관리자 계정 (root)    : systemctl restart aksusbd      (라이선스 데몬·핸들 초기화)
[3단계] 서비스 계정 (appuser) : podman compose -f <yml> up -d  (서비스 스택 재기동)
[4단계] 워밍업 대기 및 검증    : 약 8분 내외 모델 로딩 대기 후 헬스체크·파싱 테스트
```

### 1단계: 서비스 계정으로 Compose 스택 완전 중지

불필요하게 남아 있는 VLM·OCR·파서 컨테이너를 한 번에 내려 점유 중인 메모리와 라이선스 세션을 해제한다.

```bash
# 전용 서비스 계정(appuser) 세션에서 실행
cd /app/ocr-service/serving
podman compose -f docker-compose.yml down

# 잔여 컨테이너가 남지 않았는지 확인
podman ps
```

> [!TIP]
> 구버전 Podman 환경에서는 `podman compose` 대신 하이픈이 붙은 `podman-compose` 바이너리를 사용하는 경우도 있다. 또한 `docker-compose.yml` 파일명이 환경마다 다를 수 있으므로(예: `docker-compose-gpu.yml`), 셸에서 파일명 앞부분만 치고 `Tab` 자동완성으로 확인하는 습관이 안전하다.

### 2단계: `root` 계정으로 `aksusbd` 라이선스 데몬 재기동

클라이언트 컨테이너가 모두 내려간 상태에서 `aksusbd`를 재시작해 꼬인 세션과 디바이스 핸들을 초기화한다.

```bash
# root 계정 SSH 또는 sudo 권한으로 실행
sudo systemctl restart aksusbd
sudo systemctl status aksusbd --no-pager

# 1947 포트 정상 기동 재확인
ss -tulnp | grep 1947
```

> [!WARNING]
> 컨테이너가 실행 중인 상태에서 `aksusbd`를 먼저 재시작하면, 살아 있는 프로세스가 순간적으로 라이선스 체크아웃 실패를 겪거나 재연결 없이 오류 상태에 머물 수 있다. 반드시 **1단계 `down` 완료 후** `aksusbd`를 재시작해야 한다.

### 3단계: 서비스 계정으로 Compose 스택 재기동

라이선스 데몬이 정상 `active (running)` 상태인 것을 확인했다면 다시 `appuser` 계정으로 돌아와 스택을 올린다.

```bash
cd /app/ocr-service/serving
podman compose -f docker-compose.yml up -d
```

### 4단계: 모델 로딩 대기(약 8분 내외) 및 정상화 검증

OCR·파서·VLM 등 대형 AI 모델을 올리는 스택은 `podman ps`에 `Up`으로 표시되더라도 **실제 모델 가중치가 메모리/VRAM에 적재되고 라이선스 인증이 끝나기까지 보통 약 8분 내외의 워밍업 시간**이 필요하다. (모델 크기와 디스크 I/O에 따라 더 길어질 수 있다.)

이 시간 동안 성급하게 API를 찔러 `502`/`Connection refused`가 떴다고 다시 `down`/`up`을 반복하면 오히려 기동이 끝없이 밀린다. 로그와 리소스 변화를 지켜보며 기다려야 한다.

```bash
# 컨테이너 기동 로그 실시간 확인 (Ready / Uvicorn running 등 대기)
podman logs -f <ocr-or-parser-container>

# RAM / VRAM이 정상 범위로 안정화되는지 모니터링
watch -n 5 "free -h && echo '---' && nvidia-smi --query-gpu=memory.used,memory.total,utilization.gpu --format=csv"
```

준비가 완료되면 샘플 문서 파싱 API를 한 건 호출해 실제 응답과 처리 시간을 확인하고, `dmesg`에 추가 OOM 로그가 없는지 검증한다.

## 운영 환경에서 자주 놓치는 Podman 체크포인트

Docker만 쓰다가 Podman 기반 서버를 운영하면 예상치 못한 차이점에서 발목을 잡히곤 한다. 이번 장애를 계기로 함께 점검해 두면 좋은 포인트 세 가지를 정리했다.

### 1. 서버 재부팅 후 컨테이너가 자동으로 올라오지 않는 문제

Podman은 상주 데몬이 없기 때문에 `compose.yml`에 `restart: always`나 `unless-stopped`를 적어 두어도 **호스트 재부팅 시 기본값으로는 컨테이너가 자동 기동되지 않는다.**

Rootless 계정(`appuser`)으로 운영하는 컨테이너라면 **`loginctl enable-linger`**와 **`podman-restart.service`** 두 가지를 모두 활성화해야 SSH 로그인 없이도 재부팅 직후 자동으로 올라온다.

```bash
# root에서 전용 계정의 Linger 활성화 (로그아웃·재부팅 후에도 사용자 systemd 유지)
sudo loginctl enable-linger appuser

# appuser 세션에서 podman-restart 서비스 활성화
systemctl --user enable --now podman-restart.service
systemctl --user status podman-restart.service --no-pager
```

좀 더 엄격한 기동 순서(`aksusbd.service`가 먼저 뜬 뒤 컨테이너 실행)까지 제어하고 싶다면, 최근 Podman 표준 방식인 **Quadlet**(`~/.config/containers/systemd/*.container`) 유닛 파일로 관리하는 편이 훨씬 안정적이다.

### 2. 한 서버에 공존하는 VLM·파서의 메모리 상한 미지정

패치 검증용 VLM이 남았을 때 파서까지 함께 죽은 이유는 컨테이너별 메모리 제한이 없었기 때문이다. Compose 설정에서 서비스별 상한선(`mem_limit` 또는 `deploy.resources.limits.memory`)을 명시해 두면, 한 컨테이너의 과점유가 호스트 전체 OOM이나 인접 서비스 장애로 번지는 것을 완화할 수 있다.

```yaml
services:
  document-parser:
    image: registry.local/parser:latest
    restart: unless-stopped
    mem_limit: 16g
    # 필요 시 OOM 점수 조정으로 핵심 서비스 우선 보호

  ocr-vlm:
    image: registry.local/ocr-vlm:latest
    profiles: ["vlm-debug"]  # 평상시 up -d에 섞여 올라오지 않도록 프로파일 분리
    mem_limit: 24g
```

> [!TIP]
> 검증이나 테스트 때만 잠시 올리는 VLM 컨테이너는 `profiles`로 분리해 두면, 평상시 운영·패치 스크립트에서 실수로 함께 떠서 메모리를 잠식하는 인적 실수를 크게 줄일 수 있다.

### 3. Rootful Podman 실행 시 방화벽·권한 이슈 주의

Rootless로 운영하던 컨테이너를 급한 마음에 `sudo podman compose`로 띄우면 문제가 두 가지 생긴다.
- 볼륨 마운트된 파일의 소유권이 `root`로 바뀌어 이후 `appuser`로 복귀할 때 권한 오류가 난다.
- 호스트 방화벽(`firewalld`/`nftables`) 규칙과 네트워크 네임스페이스가 달라져 기존 통신이 끊어질 수 있다.

복구 시에는 **반드시 원래 구동했던 계정(`appuser`)을 그대로 유지**해야 한다.

## 복구·예방 체크리스트 및 회고

```text
[ ] free -h / nvidia-smi / dmesg -T 로 OOM 및 잔여 VLM 프로세스 확인
[ ] 구동 계정(appuser) 일치 여부 확인 (root와 혼용 금지)
[ ] appuser: podman compose -f <yml> down 완료 및 podman ps 공백 확인
[ ] root: systemctl restart aksusbd 및 1947 포트 리스닝 확인
[ ] appuser: podman compose -f <yml> up -d 실행
[ ] 모델 로딩 워밍업(약 8분 내외) 대기 후 로그·헬스체크·샘플 파싱 검증
[ ] 재부팅 대비 loginctl enable-linger 및 podman-restart.service(또는 Quadlet) 점검
```

이번 장애 대응을 통해 느낀 핵심은 **애플리케이션과 호스트 데몬 사이의 경계, 그리고 Podman 특유의 계정 격리 구조를 머릿속에 그려 두는 게 중요하다**는 점이다.

평소라면 수동 검증용으로 올려둔 VLM 하나쯤 지나치기 쉽지만, 리소스를 공유하는 온프레미스 서버에서는 "패치 후 임시 컴포넌트 종료 확인"과 "`profiles`·`mem_limit` 기반 격리"가 결국 야간 장애와 긴급 재부팅 요청을 막는 가장 확실한 방어선이다.
