+++
title = "Linux .bash_profile 완벽 정리: OS별 차이, root 계정 동작, ll 등 실무 alias 가이드"
date = 2026-12-17
description = "리눅스 셸 초기화 파일(.bash_profile, .bashrc, .profile)의 로딩 순서와 Rocky Linux·Ubuntu·macOS별 차이, root 계정(su vs su -) 주의사항, 그리고 ll을 비롯한 실무 alias 활용법을 정리한다."
draft = false

[taxonomies]
categories = ["Infrastructure"]
tags = ["Linux", "Bash", "Shell", "Rocky Linux", "Ubuntu"]
authors = ["cocoparoma"]

[extra]
toc = true
+++

## `.bash_profile`이란? (`.bashrc`와의 핵심 차이)

리눅스 서버에 SSH로 접속하거나 터미널을 열면 Bash는 사용자 환경변수(`PATH`, `LANG` 등)와 단축 명령어(`alias`)를 자동으로 불러온다. 이때 가장 헷갈리는 파일이 바로 **`~/.bash_profile`**과 **`~/.bashrc`**다.

핵심 기준은 단 하나, **로그인 셸(Login Shell)인가, 비로그인 셸(Non-login Shell)인가**다.

| 파일 | 실행 시점 | 주로 넣는 설정 |
| :--- | :--- | :--- |
| **`/etc/profile`** | 모든 사용자의 로그인 시 최초 실행 | 시스템 전역 `PATH`, `umask`, `/etc/profile.d/*.sh` 로드 |
| **`~/.bash_profile`** | **로그인 셸**(SSH 접속, `su -`, `sudo -i`, TTY 로그인) 시 1회 실행 | `PATH`, `JAVA_HOME`, `CARGO_HOME` 등 환경변수 export |
| **`~/.bashrc`** | **비로그인 대화형 셸**(새 터미널 창 열기, `bash` 실행, `su` 하이픈 없음) 시마다 실행 | `alias`(`ll`, `grep` 색상 등), 프롬프트(`PS1`), 셸 함수 |

### 로그인 셸 로딩 흐름

```text
[SSH 로그인 / su - / sudo -i]
        │
        ▼
  /etc/profile  ──▶  /etc/profile.d/*.sh (전역 alias·환경 로드)
        │
        ▼
  ~/.bash_profile  (없으면 ~/.bash_login → ~/.profile 순으로 탐색)
        │
        ▼  (내부에서 명시적으로 source 호출)
  ~/.bashrc  ──▶  /etc/bashrc (또는 /etc/bash.bashrc)
```

> [!TIP]
> 실무에서는 **환경변수(`export PATH=...`)는 `~/.bash_profile`에, `alias`와 프롬프트 설정은 `~/.bashrc`에 두고**, `~/.bash_profile` 안에서 `~/.bashrc`를 불러오도록 구성하는 것이 정석이다. 그래야 SSH 로그인과 서브 셸 양쪽 모두에서 일관된 환경이 유지된다.

```bash
# ~/.bash_profile 기본 패턴
if [ -f ~/.bashrc ]; then
    . ~/.bashrc
fi
```

---

## OS별 초기화 파일 차이

같은 리눅스라도 배포판(RHEL 계열 vs Debian/Ubuntu 계열)과 macOS에 따라 기본 파일 구성이 다르다.

| OS / 환경 | 기본 로그인 파일 | 특징 및 주의사항 |
| :--- | :--- | :--- |
| **Rocky Linux / RHEL / CentOS** | `~/.bash_profile` | 기본 생성되며 내부에서 `~/.bashrc`를 자동 호출. `/etc/profile.d/colorls.sh`에서 `ll`이 전역 정의됨 |
| **Ubuntu / Debian / WSL2** | **`~/.profile`** | 기본적으로 `~/.bash_profile`이 **없음**. `.profile`이 `~/.bashrc`를 호출하는 구조 |
| **macOS (Catalina 이후)** | `~/.zprofile` / `~/.zshrc` | 기본 셸이 `bash`에서 **`zsh`**로 변경되어 `.bash_profile`을 읽지 않음 |

> [!WARNING]
> **Ubuntu / WSL2에서 가장 자주 겪는 함정**: Bash는 `~/.bash_profile`이 존재하면 **`~/.profile`을 아예 읽지 않고 건너뛴다.** Ubuntu에서 안내 문서만 보고 `~/.bash_profile`을 새로 만들었는데 갑자기 기존 `PATH`나 `alias`가 안 먹힌다면, `~/.bash_profile` 안에 `source ~/.profile` 또는 `source ~/.bashrc`를 추가해 주어야 한다.

---

## `root` 계정과 `su` vs `su -`의 차이

서버 운영 시 일반 계정에서 `root`로 전환할 때 하이픈(`-`) 하나 차이로 `.bash_profile` 로딩 여부가 완전히 달라진다.

| 명령어 | 셸 종류 | `/root/.bash_profile` 로드 | `PATH` 및 작업 디렉터리 |
| :--- | :--- | :---: | :--- |
| **`su`** (또는 `su root`) | Non-login Shell | **로드 안 됨** | 기존 일반 계정의 `PATH`·현재 폴더 유지 |
| **`su -`** (또는 `sudo -i`) | **Login Shell** | **로드 됨** | `/root`로 이동, `/sbin`·`/usr/sbin` 포함 `root` 환경 완전 적용 |

실무에서 `su`로만 전환했다가 `storcli64`, `fdisk`, `iptables`, `usermod` 같은 `/sbin` 경로 명령어를 못 찾거나(`command not found`), DB 계정의 환경변수가 꼬이는 사고가 잦다. 계정 전환 시에는 항상 **`su -`** 또는 **`sudo -i`**(DB 계정은 `su - postgres`)를 습관화하는 것이 안전하다.

### `root` 계정의 기본 안전장치 (`alias`)

Rocky Linux / RHEL의 `/root/.bashrc`를 열어보면 일반 계정과 달리 실수 방지용 대화형 옵션(`-i`)이 기본으로 걸려 있다.

```bash
# /root/.bashrc 기본 안전 별칭
alias rm='rm -i'
alias cp='cp -i'
alias mv='mv -i'
```

- 파일 삭제·덮어쓰기 전 확인 프롬프트(`y/n`)를 띄워 치명적인 실수를 막아준다.
- 반대로 스크립트나 대량 작업 시 일시적으로 이 `alias`를 우회하고 싶다면 명령어 앞에 **역슬래시(`\`)**를 붙이면 된다.

```bash
# alias를 무시하고 원본 명령어 실행
\rm -rf /tmp/old_cache
\cp -f a.conf b.conf
```

---

## `ll`은 대체 무엇의 약어인가? (+ 실무 필수 `alias` 모음)

터미널에서 습관처럼 치는 `ll`은 리눅스 자체 바이너리가 아니라 **`ls` 명령어에 옵션을 묶어둔 `alias`(별칭)**다. 보통 **"Long Listing"**의 약어로 부르며, OS마다 매핑된 실제 옵션이 조금씩 다르다.

| 별칭 | Rocky Linux / RHEL 기본값 | Ubuntu / Debian 기본값 | 의미 |
| :--- | :--- | :--- | :--- |
| **`ll`** | `ls -l --color=auto` | `ls -alF` | 파일 권한·소유자·용량·수정일을 상세 목록으로 출력 (Ubuntu는 숨김 파일 `-a`와 파일 타입 기호 `-F` 포함) |
| **`la`** | *(기본 없음)* | `ls -A` | `.`과 `..`을 제외한 모든 숨김 파일까지 출력 |
| **`l`** | *(기본 없음)* | `ls -CF` | 컬럼 형태로 간결하게 출력 (디렉터리는 `/`, 실행 파일은 `*` 표시) |

현재 접속한 서버에서 `ll`이나 특정 명령어가 어떤 `alias`로 정의되어 있는지 확인하려면 `type` 또는 `alias` 명령어를 사용한다.

```bash
type ll
# 출력 예시 (Rocky): ll is aliased to `ls -l --color=auto'
# 출력 예시 (Ubuntu): ll is aliased to `ls -alF'

# 현재 셸에 등록된 모든 alias 목록 조회
alias
```

### 인프라 엔지니어 실무 추천 `alias`

`~/.bashrc`에 아래 별칭들을 추가해 두면 장애 대응과 일상 점검 속도가 크게 올라간다.

```bash
# 1. 파일 목록 (사람이 읽기 쉬운 용량 단위 + 시간 역순 정렬)
alias ll='ls -alFh --time-style=long-iso'
alias lt='ls -altrh'                      # 최근 수정된 파일이 맨 아래로

# 2. 시스템 · 디스크 · 네트워크 점검
alias dfh='df -hT'                        # 파일시스템 타입과 용량을 한눈에
alias ports='ss -tulpn'                   # 리스닝 중인 TCP/UDP 포트와 프로세스 확인
alias psg='ps -ef | grep -v grep | grep -i'

# 3. 안전장치 & 로그
alias rm='rm -i'
alias grep='grep --color=auto'
alias jerr='journalctl -p err -n 50 --no-pager'
```

---

## 실무용 `.bash_profile` / `.bashrc` 추천 설정과 적용 방법

### 1. 히스토리 타임스탬프 및 운영 편의 설정 (`~/.bashrc`)

장애 복구나 작업 이력 추적 시 `history`에 **언제 어떤 명령어를 쳤는지 날짜·시간이 함께 남도록** 설정해 두면 매우 유용하다.

```bash
# 히스토리 크기 확장 및 타임스탬프 기록
export HISTSIZE=10000
export HISTFILESIZE=20000
export HISTTIMEFORMAT="%Y-%m-%d %H:%M:%S  "
export HISTCONTROL=ignoredups:erasedups

# 작업 디렉터리 및 PATH 추가 (~/.bash_profile)
export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"
```

### 2. 수정 후 즉시 반영 (`source`)

`.bash_profile`이나 `.bashrc`를 수정한 뒤에는 재로그인하지 않아도 `source`(또는 `.`) 명령어로 현재 셸에 즉시 반영할 수 있다.

```bash
source ~/.bash_profile
# 또는 축약형
. ~/.bashrc
```

---

## 주의사항: `.bash_profile`에 `echo`를 넣으면 안 되는 이유

초보 시절 로그인 환영 문구를 띄우려고 `~/.bash_profile`이나 `~/.bashrc`에 `echo "Welcome!"`을 넣었다가 **`scp`, `sftp`, `rsync` 파일 전송이 갑자기 실패**하는 장애를 겪는 경우가 매우 많다.

- `scp`나 `sftp`는 SSH 연결 직후 프로토콜 핸드셰이크 메시지를 주고받는데, 초기화 파일이 표준 출력(`stdout`)으로 텍스트를 내뱉으면 프로토콜이 깨지면서 `Received message too long` 오류를 내고 끊어진다.
- 출력이 꼭 필요하다면 아래처럼 **대화형 셸(`$-`에 `i` 포함)일 때만 실행**되도록 조건문으로 감싸야 한다.

```bash
# 비대화형 셸(scp, sftp, 자동화 스크립트 등)이면 여기서 즉시 종료
case $- in
    *i*) ;;
      *) return;;
esac
```

---

## 요약 체크리스트

```text
[ ] 환경변수(PATH 등)는 ~/.bash_profile, alias·프롬프트는 ~/.bashrc에 분리 관리
[ ] Ubuntu/WSL2에서 ~/.bash_profile을 새로 만들면 ~/.profile이 무시되므로 주의
[ ] 계정 전환은 항상 Login Shell(su -, sudo -i)로 수행해 PATH와 소유권 오염 방지
[ ] 현재 서버의 ll 정의는 type ll 또는 alias로 확인, 우회 시 \명령어 사용
[ ] scp/sftp 장애 방지를 위해 초기화 파일에 무조건적인 echo 출력 금지
```
