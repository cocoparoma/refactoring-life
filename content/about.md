+++
title = "About"
template = "page.html"

[extra]
toc = true
no_comments = true
+++

> **On-premise Linux Infrastructure & Rust Application Builder**  
> 폐쇄망 인프라를 안정적으로 운영하고, 가볍고 단단한 소프트웨어를 바닥부터 직접 만듭니다.

[![GitHub](https://img.shields.io/badge/GitHub-cocoparoma-181717?style=flat-square&logo=github&logoColor=white)](https://github.com/cocoparoma)
[![Email](https://img.shields.io/badge/Email-bnbz201@naver.com-16A34A?style=flat-square)](mailto:bnbz201@naver.com)
[![Blog](https://img.shields.io/badge/Blog-Refactoring_Life-0F766E?style=flat-square)](https://cocoparoma.github.io/refactoring-life/)

안녕하세요, 온프레미스 환경에서 Linux 서버·컨테이너·DB 인프라를 운영하고, 동시에 시스템·응용 소프트웨어 개발로 영역을 넓혀가고 있는 **cocoparoma**입니다.

현장에서 물리 서버와 폐쇄망 시스템을 다루다 보면 *"OS와 네트워크 밑단이 실제로 어떻게 동작하는가?"*를 직접 확인해야 직성이 풀립니다. 운영 실무에서 쌓은 장애 대응·품질 관리 감각에, Rust와 Linux 기반의 직접 구현 경험을 더해 **제약이 많은 환경에서도 신뢰할 수 있게 돌아가는 소프트웨어**를 만드는 것을 목표로 합니다.

## Tech Stack

**Languages & Systems**  
![Rust](https://img.shields.io/badge/Rust-000000?style=flat-square&logo=rust&logoColor=white)
![Java](https://img.shields.io/badge/Java-ED8B00?style=flat-square)
![JavaScript](https://img.shields.io/badge/JavaScript-F7DF1E?style=flat-square&logo=javascript&logoColor=black)
![Shell Script](https://img.shields.io/badge/Shell_Script-4EAA25?style=flat-square&logo=gnubash&logoColor=white)
![SQL](https://img.shields.io/badge/SQL-4479A1?style=flat-square)

**OS, Containers & Infrastructure**  
![Rocky Linux](https://img.shields.io/badge/Rocky_Linux-10B981?style=flat-square&logo=rockylinux&logoColor=white)
![Ubuntu](https://img.shields.io/badge/Ubuntu_WSL2-E95420?style=flat-square&logo=ubuntu&logoColor=white)
![Linux](https://img.shields.io/badge/Linux_systemd-333333?style=flat-square&logo=linux&logoColor=FCC624)
![Docker](https://img.shields.io/badge/Docker-2496ED?style=flat-square&logo=docker&logoColor=white)
![Podman](https://img.shields.io/badge/Podman-892CA0?style=flat-square&logo=podman&logoColor=white)
![K3s](https://img.shields.io/badge/K3s-333333?style=flat-square&logo=k3s&logoColor=FFC61C)

**Data, Web & Tools**  
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![Apache](https://img.shields.io/badge/Apache2-D22128?style=flat-square&logo=apache&logoColor=white)
![RESTful JSON](https://img.shields.io/badge/RESTful_/_JSON_API-2563EB?style=flat-square)
![Git](https://img.shields.io/badge/Git-F05032?style=flat-square&logo=git&logoColor=white)
![Godot](https://img.shields.io/badge/Godot-478CBF?style=flat-square&logo=godotengine&logoColor=white)

## Experience & What I Do

**Server-side System Engineer & PMO** (`2025.05 ~ Present`)  
금융권 온프레미스 AI 서비스 플랫폼 구축 사업에서 Linux 인프라 운영, 보안·품질 통제 및 프로젝트 관리(PMO)를 수행하고 있습니다.

| 영역 | 주요 수행 내용 |
| :--- | :--- |
| **Linux & Container Ops** | Rocky Linux 9 기반 운영·개발 및 GPU 서버 점검, `systemd`·Podman·Docker 서비스 운영, PostgreSQL(Patroni HA) 클러스터 패치 검증 및 로그 기반 장애 추적 |
| **Physical Infra & HA** | IDC 물리 서버 랙 마운팅 및 콘솔 복구, `storcli64`·`ilorest` 기반 RAID 0→1 온라인 전환 검증, ReaR·`tar` 기반 OS 백업 및 복구 절차 수립 |
| **Network & Security** | 폐쇄망 방화벽·VPN 연동 및 L4 로드밸런서 라우팅 병목 분석, DB 최소 권한 체계 정의, 소스코드·웹·인프라 보안 취약점 점검 대응 |
| **Quality & Coordination** | 유관 부서 및 다수 수행사 간 통합·사용자 테스트 집계, 결함 추적, PoC 환경 지원 및 기술 이슈·일정 조율 |

## Projects & Experiments

### 1. OAuth2 · SSO Gateway Prototype
- **Stack**: `Rust`, `Axum`, `Tokio`, `Linux`, `Apache2`, `systemd`
- 비동기 런타임(Tokio)과 Axum을 활용해 RESTful·JSON 기반의 경량 OAuth2·SSO 인증 게이트웨이 프로토타입을 설계·구현했습니다.
- Apache2 리버스 프록시 연동과 `systemd` 데몬 등록까지 구성하며, Linux 환경에서의 실제 서비스 배포·운영 구조를 검증했습니다.

### 2. Offline-First Local Utility & UI Tools
- **Stack**: `Rust`, `WASM`, `Dioxus`, `CLI / TUI / GUI`
- 외부 네트워크와 런타임 설치가 제한된 폐쇄망·로컬 환경에서 즉시 실행할 수 있는 단일 바이너리 관리 도구를 제작했습니다.
- 일정·산출물·이슈 관리 자동화와 WASM/Dioxus 기반 경량 UI 실험을 통해 응용 계층과 시스템 계층의 효율적인 인터페이스 설계를 탐구했습니다.

### 3. Linux · Container Local Lab
- **Stack**: `WSL2`, `Ubuntu`, `Docker`, `Podman`, `K3s`
- 레거시 Ubuntu LTS 환경의 인플레이스(in-place) OS 업그레이드 시나리오를 WSL2에서 사전 검증했습니다.
- 로컬 K3s 및 컨테이너 환경에서 서비스 격리, 볼륨 구성, 네트워크 라우팅과 장애 복구 흐름을 상시 실험합니다.

### 4. ECS 3D System Architecture Prototype
- **Stack**: `Rust`, `Bevy`, `Rapier3D`, `Godot Engine`
- ECS(Entity Component System) 기반 데이터 지향 설계와 물리 엔진(Rapier3D)을 결합한 3D 프로토타입을 구현하며 메모리 구조와 프레임 성능을 연구하고 있습니다.

## Engineering Principles

- **Zero-Dependency & Offline-First**: 외부 라이브러리나 인터넷 연결에 기대기보다, 폐쇄망에서도 파일 하나로 단단하게 동작하는 단일 바이너리와 단순한 설정(TOML, SQLite)을 선호합니다.
- **Root-Cause Debugging**: 증상만 임시로 덮기보다 애플리케이션 로그 → OS 커널 → 스토리지·네트워크·하드웨어 계층까지 내려가 원인을 교차 검증합니다.
- **Reproducible Documentation**: "한 번 해결하고 끝"이 아니라, 장애 상황에서도 그대로 따라 쳐서 복구할 수 있는 절차와 명령어 기록을 남깁니다.

## Uses

| 분류 | 사용 중인 환경 및 도구 |
| :--- | :--- |
| **OS** | Windows 11 + WSL2 (Ubuntu 24.04 LTS), Rocky Linux 9 |
| **Editor & Terminal** | VS Code, Zed, Tabby, MobaXterm |
| **DB & Server Ops** | DBeaver (Portable), `storcli64`, `ilorest` |
| **Blog Engine** | Zola (Duckquill) + GitHub Actions & GitHub Pages |

## Now & Off the Keyboard

- **Now (`2026.12`)**: 물리 서버 가용성 작업(RAID 전환·OS 백업/복구) 정리, Linux 기반 Application S/W 및 시스템 프로그래밍 영역 확장, 실무·개인 프로젝트 아카이빙
- **Off the Keyboard**: 주 2~3회 운동과 디카페인 커피 한 잔으로 체력과 리듬을 챙기고, 피아노와 댄스 동아리 같은 취미로 머리를 식히며 일과 삶의 균형을 맞추고 있습니다.

## About This Blog

> [!NOTE]
> 본 블로그에 올라오는 모든 인프라·트러블슈팅 문서는 보안 준수를 위해 특정 기관명, IP, 호스트명, 내부 정책을 완전히 제거하고 **범용 기술 가이드 형태**로 비식별화하여 작성합니다.

화려한 개념 요약보다는 **직접 부딪히고, 뜯어보고, 검증한 기록**을 남기는 작업실입니다.

> *"시스템도, 코드도, 일상도 — 그저 돌아가게 두지 않고 계속 리팩토링 중입니다."*
