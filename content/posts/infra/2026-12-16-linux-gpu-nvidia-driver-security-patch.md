+++
title = "폐쇄망 Linux GPU 서버 NVIDIA 드라이버 보안 취약점 업데이트 가이드"
date = 2026-12-16
description = "KISA 보안 권고에 대응해 온프레미스 폐쇄망 AI 서버의 NVIDIA GPU 드라이버를 R580 브랜치 내에서 안전하게 패치하고, 서비스 중단 최소화 및 버전 불일치 트러블슈팅 절차를 정리한다."
draft = false

[taxonomies]
categories = ["Infrastructure"]
tags = ["Linux", "NVIDIA", "GPU", "Security", "Troubleshooting"]
authors = ["cocoparoma"]

[extra]
toc = true
+++

## 배경 및 취약점 대응 전략

AI 추론·OCR 서비스를 컨테이너로 운영하는 온프레미스 Linux GPU 서버에서 KISA 보안 공지(NVIDIA GPU 드라이버 취약점, CVSS 7.8급 권한 상승 및 서비스 거부 등)가 내려오면 신속하게 보안 패치를 적용해야 한다.

문제는 **외부 인터넷이 차단된 폐쇄망 환경**이면서 동시에 **실시간 AI 서비스가 가동 중인 이중화 운영 서버**라는 점이다. 무작정 최신 메이저 버전으로 올리거나 서비스 도중 드라이버를 덮어쓰면 컨테이너 런타임 호환성이 깨지거나 GPU가 응답 불능 상태에 빠질 수 있다.

### 1. 왜 최신 메이저 버전이 아닌 '동일 브랜치 패치 버전'인가?

예를 들어 기존 서버가 R580 브랜치(`580.126.09`)를 사용 중이고, 패치 버전으로 동일 R580 계열(`580.196.11` 등)과 상위 메이저 브랜치(`595.x`, `615.x`)가 함께 배포된 상황이라고 가정하자.

엔터프라이즈 AI 운영 환경에서는 **기존과 동일한 메이저 브랜치(R580)의 최신 보안 패치 버전**을 선택하는 것이 안전하다.

- **CUDA 및 컨테이너 호환성 유지**: 메이저 브랜치를 올리면 기존 컨테이너 이미지 내부의 CUDA 라이브러리, PyTorch/TensorRT, NVIDIA Container Toolkit과의 예상치 못한 충돌 리스크가 커진다.
- **변경 범위 최소화**: 동일 브랜치 내 마이너 패치는 보안 취약점 수정과 안정성 패치에 집중되어 있어 검증 및 롤백 부담이 훨씬 적다.

> [!NOTE]
> 본 글은 실제 온프레미스 폐쇄망 Linux GPU 서버 보안 패치 경험을 바탕으로 작성했으며, 특정 기관명·호스트명·IP 등 민감 정보는 모두 비식별화했다.

## 사전 점검: 폐쇄망에서 반드시 먼저 확인할 4가지

폐쇄망 서버는 작업 도중 의존성 패키지가 없다고 `dnf install`로 바로 내려받을 수 없다. 반입 전 아래 네 가지를 반드시 선행 점검해야 한다.

### 1. 현재 드라이버 버전 및 설치 방식 확인

기존 드라이버가 **패키지 매니저(`rpm`/`dnf`)**로 설치되었는지, **공식 바이너리(`.run`)**로 설치되었는지 반드시 확인해야 한다. 두 방식을 혼용하면 라이브러리 경로가 꼬여 장애가 발생한다.

```bash
# 현재 드라이버 버전 및 CUDA 버전 확인
nvidia-smi

# RPM 패키지 설치 여부 확인 (결과가 비어 있으면 .run 방식일 가능성 높음)
rpm -qa | grep -i nvidia

# 커널 모듈 상세 정보 및 라이선스(독점 vs 오픈 커널 모듈) 확인
modinfo nvidia | grep -E "filename|version|license"
```

> [!IMPORTANT]
> 기존에 `.run` 파일로 설치된 환경이라면 업데이트도 동일하게 `.run` 파일로, 로컬 RPM 레포지토리 기반이라면 RPM 패키지로 통일해야 한다. 또한 커널 모듈 타입(`Proprietary` vs `MIT/GPLv2 Open Kernel Module`)도 기존과 일치시키는 것이 안전하다.

### 2. 커널 버전과 `kernel-devel` 일치 여부 확인

`.run` 인스톨러나 DKMS 기반으로 드라이버를 설치할 때는 현재 실행 중인 커널 헤더로 모듈을 컴파일한다. `uname -r`과 설치된 `kernel-devel` 버전이 다르면 설치 중간에 실패한다.

```bash
# 현재 부팅된 커널 버전
uname -r

# 설치된 kernel-devel / kernel-headers 및 컴파일 도구 확인
rpm -qa | grep -E "kernel-devel|kernel-headers"
which gcc make
```

### 3. 패치 파일 무결성 검증 및 원복(Rollback) 파일 확보

망연계 시스템을 통해 반입한 신규 드라이버 설치 파일의 해시값을 검증하고, 이상 발생 시 즉시 되돌릴 수 있도록 **기존 버전 설치 파일도 로컬에 함께 보관**해 둔다.

```bash
# 신규 드라이버 및 원복용 기존 드라이버 파일 확인
ls -lh /root/nvidia-patch/
sha256sum /root/nvidia-patch/NVIDIA-Linux-x86_64-580.196.11.run
```

## 서비스 무중단 가능 여부와 순차 적용(Rolling Update) 전략

현장에서 가장 자주 나오는 질문 중 하나는 **"GPU 드라이버 업데이트를 서비스 중에 무중단으로 바로 할 수 있는가?"**이다.

결론부터 말하면 **단일 노드 기준 무중단 업데이트는 불가능하다.** GPU 드라이버는 리눅스 커널 모듈(`nvidia.ko`, `nvidia_uvm.ko` 등)을 교체하는 작업이기 때문에, GPU를 점유하고 있는 모든 AI 컨테이너와 데몬(`nvidia-persistenced`)을 반드시 중지해야 한다. 또한 커널 모듈과 유저 공간 라이브러리를 깔끔하게 일치시키려면 설치 후 **시스템 리부팅**이 가장 확실하다.

따라서 전체 서비스 중단을 피하려면 이중화 구성을 활용해 **단계별 순차 작업(Rolling Update)**으로 접근해야 한다.

```text
[1단계] 개발 서버 (선행 검증)
   └─ 드라이버 업데이트 → 리부팅 → AI 컨테이너 기동 및 추론 정상 검증

[2단계] 운영 서버 #2 (L4/네트워크 트래픽 차단 후 싱글 검증)
   └─ 트래픽 격리 → 서비스 Stop → 드라이버 업데이트 → 리부팅
   └─ 서비스 Start → 단독(Single) 정상 동작 확인 → 트래픽 복귀

[3단계] 운영 서버 #1 (운영 #2 정상 서비스 확인 후 동일 절차 진행)
   └─ 트래픽 격리 → 서비스 Stop → 드라이버 업데이트 → 리부팅
   └─ 서비스 Start → 정상 동작 확인 → 이중화 복구 완료
```

> [!WARNING]
> 개발 서버에서 컨테이너 GPU 인식이나 모델 로딩이 실패하면 운영 서버 작업을 즉시 보류해야 한다. 운영 단계에서도 #2 노드 단독 검증이 끝나기 전에는 절대 #1 노드에 손을 대지 않는다.

## GPU 드라이버 업데이트 실행 절차

아래는 `.run` 오프라인 인스톨러 기준 표준 절차다. (RPM 로컬 레포 환경이라면 설치 단계만 `dnf localinstall` / `dnf upgrade`로 치환한다.)

### 1. 트래픽 격리 및 GPU 점유 프로세스 중지

먼저 로드밸런서(L4) 또는 네트워크 정책에서 작업 대상 노드로 유입되는 트래픽을 차단한 뒤, GPU를 사용하는 모든 컨테이너와 백그라운드 데몬을 중지한다.

{% raw %}
```bash
# 1. GPU 사용 중인 컨테이너 중지 (Docker 또는 Podman)
docker ps --format "table {{.Names}}\t{{.Status}}"
docker stop <ai-service-container>

# 2. nvidia-persistenced 데몬 중지
sudo systemctl stop nvidia-persistenced

# 3. GPU 디바이스 파일을 점유 중인 잔여 프로세스 확인 (출력이 비어야 안전)
sudo fuser -v /dev/nvidia*
sudo lsof /dev/nvidia*
```
{% endraw %}

### 2. 드라이버 설치 및 리부팅

잔여 점유 프로세스가 없는 것을 확인했다면 오프라인 인스톨러를 실행한다. 헤드리스(Headless) 서버 환경에서는 불필요한 32비트 호환 라이브러리나 X11 설정을 제외하고 깔끔하게 설치하는 것이 좋다.

```bash
chmod +x /root/nvidia-patch/NVIDIA-Linux-x86_64-580.196.11.run

# 헤드리스 서버 기준 사일런트 설치 예시
sudo /root/nvidia-patch/NVIDIA-Linux-x86_64-580.196.11.run \
  --silent \
  --no-cc-version-check \
  --disable-nouveau
```

> [!TIP]
> 오픈 커널 모듈(`MIT/GPLv2`)을 사용하던 서버라면 `--kernel-module-type=open` 옵션을, 기존 독점 모듈을 유지해야 한다면 `--kernel-module-type=proprietary` 옵션을 명시해 의도치 않은 모듈 전환을 방지할 수 있다.

설치가 오류 없이 끝나면 커널 모듈과 유저 공간 라이브러리를 깨끗하게 로드하기 위해 시스템을 재부팅한다.

```bash
sudo reboot
```

### 3. 재부팅 후 검증 및 서비스 재기동

서버가 올라오면 호스트 레벨 → 컨테이너 레벨 → 애플리케이션 레벨 순으로 3단계 검증을 수행한다.

```bash
# 1. 호스트 레벨: 드라이버 버전 및 GPU 인식 확인
nvidia-smi
cat /proc/driver/nvidia/version

# 2. 데몬 상태 확인
sudo systemctl status nvidia-persistenced --no-pager

# 3. 컨테이너 런타임 GPU 패스스루 확인 (Docker 기준)
docker run --rm --gpus all <local-ai-image> nvidia-smi
```

컨테이너 내부에서도 `nvidia-smi`가 새 드라이버 버전으로 정상 출력된다면 AI 서비스를 기동하고, 실제 API 추론 요청을 보내 단독 동작(Single Test)을 확인한 뒤 트래픽을 복귀시킨다.

## 자주 마주치는 트러블슈팅 포인트

### 1. `Failed to initialize NVML: Driver/library version mismatch`

- **원인**: 드라이버 설치 직후 재부팅을 생략했거나, GPU 점유 프로세스가 남아 있어 구버전 커널 모듈(`nvidia.ko`)이 언로드되지 않은 상태에서 신버전 유저 공간 라이브러리(`libnvidia-ml.so`)만 올라간 경우 발생한다.
- **해결**: 커널 모듈 버전(`/proc/driver/nvidia/version`)과 라이브러리 버전을 확인한 뒤, GPU 점유 프로세스를 모두 내리고 리부팅하면 즉시 해결된다.

### 2. `Unable to find the kernel source tree for the currently running kernel`

- **원인**: 현재 부팅된 커널(`uname -r`)과 일치하는 `kernel-devel` 패키지가 없거나, OS 커널만 업데이트된 뒤 재부팅하지 않아 실행 중인 커널과 설치된 헤더 버전이 어긋난 상태다.
- **해결**: 사전 점검 단계에서 `uname -r`과 `rpm -qa | grep kernel-devel` 일치 여부를 확인하고, 폐쇄망 반입 시 해당 버전의 `kernel-devel` RPM을 함께 준비해야 한다.

### 3. 컨테이너 기동 시 `OCI runtime create failed: nvidia-container-cli` 오류

- **원인**: 드라이버 교체 후 컨테이너 런타임 설정이나 `nvidia-ctk` CDI 스펙이 갱신되지 않았거나, 이전 드라이버의 심볼릭 링크가 남아 충돌하는 경우다.
- **해결**: `sudo systemctl restart docker`(또는 `podman` 환경의 경우 `nvidia-ctk cdi generate --output=/etc/cdi/nvidia.yaml`)로 런타임 및 CDI 스펙을 갱신한 뒤 컨테이너를 재기동한다.

## 작업 후 점검 체크리스트 및 회고

```text
[ ] 개발 서버 선행 패치 및 AI 추론 테스트 완료
[ ] 운영 서버 순차 적용 (트래픽 차단 → 업데이트 → 리부팅 → 싱글 검증 → 복귀)
[ ] nvidia-smi 및 /proc/driver/nvidia/version 버전 일치 확인
[ ] 컨테이너 내부 GPU 인식 및 VRAM 할당 정상 확인
[ ] 작업 중 이상 발생 시 즉시 중단 및 이전 드라이버 원복 파일 대기
```

GPU 드라이버 보안 패치는 명령어 자체만 보면 5~10분이면 끝나는 단순 작업처럼 보이지만, **실제 운영 안정성은 설치 명령어가 아니라 사전 점검과 순차 검증 절차에서 갈린다.**

특히 폐쇄망 AI 서버에서는 "동일 메이저 브랜치 내 패치 선정", "기존 설치 방식 및 커널 헤더 사전 대조", 그리고 "노드별 트래픽 격리 후 리부팅·단독 검증"이라는 세 가지 원칙만 지켜도 예기치 못한 서비스 장애를 대부분 사전에 차단할 수 있다.
