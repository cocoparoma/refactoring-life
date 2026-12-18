+++
title = "애플리케이션에서 전기 신호까지: Linux 소켓(Socket) 통신 풀스택 완벽 해부"
date = 2026-12-18
description = "TCP 소켓 통신의 본질(1:1 바이트 스트림)부터 파일 디스크립터(FD), syscall, 커널 자료구조(struct file·struct sock·sk_buff), DMA·NAPI·PHY 물리 계층까지 위에서 아래로 한 번에 정리한다."
draft = false

[taxonomies]
categories = ["Programming"]
tags = ["Socket", "Linux", "TCP", "Kernel", "Network"]
authors = ["cocoparoma"]

[extra]
toc = true
+++

## 전체 지도: 코드 한 줄에서 물리 신호까지

보통 네트워크 프로그래밍을 시작하면 `socket()` → `connect()` → `send()`나 Rust의 `TcpStream::write_all()`만 호출하고 끝낸다. 하지만 그 호출 한 번이 실제로 상대방 컴퓨터까지 도착하려면 **유저 공간의 번호표(FD) → CPU 권한 전환 → 커널 자료구조 → 드라이버와 하드웨어(DMA·인터럽트) → 물리 신호**라는 긴 계층을 관통해야 한다.

이 글에서는 위에서 아래로 내려가는 순서로 Linux 환경에서 소켓 통신이 실제로 어떻게 동작하는지 한 번에 꿰뚫어 본다.

```text
[User Space]        프로그램: write(4, "hi", 2)
─────────────────── syscall (x86_64) / svc #0 (ARM64) : Ring 3 → Ring 0 ───────────────────
[Kernel - VFS]      task_struct → files_struct → fdtable[4] → struct file (f_op)
[Kernel - Socket]   struct socket → struct sock (TCP 상태, 송·수신 큐, 타이머)
[Kernel - Stack]    TCP → IP → Ethernet  (struct sk_buff 하나로 헤더 덧씌우기)
[Kernel - Driver]   net_device → NIC 드라이버 (링 버퍼에 디스크립터 등록)
─────────────────── PCIe 버스 / MMIO 레지스터(Doorbell) / DMA / IRQ ───────────────────────
[Hardware]          NIC (MAC 컨트롤러 → PHY 칩)
[Physical]          랜선 전기 신호 / 광케이블 빛 / 무선 전파(RF)
```

## 1. 응용 계층: TCP 소켓 통신의 본질

흔히 TCP 소켓 통신을 "1:1 혹은 1:N으로 실시간 통신하는 기술"로 뭉뚱그려 이해하기 쉽다. 하지만 정확히 짚어야 할 핵심은 두 가지다.

### 1. TCP 연결 하나는 무조건 1:1이다

TCP 소켓 연결 하나(`accept()` 결과나 `TcpStream`)는 **`(출발지 IP, 출발지 Port, 목적지 IP, 목적지 Port)` 4튜플로 묶인 1:1 전용 파이프**다. 채팅 서버나 API 서버가 다수(1:N)와 동시에 대화하는 것은 TCP 자체가 1:N을 지원해서가 아니라, 서버가 **1:1 연결 N개를 열어 두고 멀티스레드나 `epoll`로 동시 처리**하기 때문이다.

*(네트워크 레벨에서 연결 없이 브로드캐스트·멀티캐스트 1:N을 직접 지원하는 쪽은 UDP다.)*

### 2. 본질은 '초저지연 실시간'이 아니라 '신뢰성과 순서 보장'이다

TCP는 중간에 패킷 하나가 유실되면 **재전송으로 찾아올 때까지 뒤쪽 데이터를 애플리케이션으로 올려보내지 않는다**(순서 보장, Head-of-Line Blocking).

| 구분 | 비유 | 특징 | 주로 쓰는 곳 |
| :--- | :--- | :--- | :--- |
| **TCP 소켓** | 1:1 전화 통화 | 연결 필수, 양방향, 무손실·순서 보장, 경계 없음(스트림) | 장비 제어·명령 통신, DB, SSH, API 서버 |
| **UDP 소켓** | 엽서 던지기 / 확성기 | 비연결, 빠름, 유실·순서 역전 가능, 1:N 브로드캐스트 가능 | 영상·음성 스트리밍, DNS, 실시간 게임 좌표 |
| **HTTP / REST** | 통화할 때 쓰는 대화 양식 | TCP 소켓 **위**에서 동작하는 애플리케이션 규칙(헤더·JSON 등) | 웹 서비스, RESTful API |

> [!NOTE]
> 한 글자도 깨지거나 빠지면 안 되는 제어 명령·상태 API·파일 전송에는 TCP를, 예전 패킷을 기다리느니 최신 데이터를 바로 받아야 하는 스트리밍·위치 동기화에는 UDP를 주로 선택한다.

## 2. OS가 제공하는 소켓 인터페이스와 양방향 바이트 스트림

### 1. "OS가 제공하는 소켓 인터페이스"란?

일반 애플리케이션은 보안과 안정성 때문에 **랜카드(NIC) 하드웨어를 직접 제어할 수 없다.** 패킷 헤더 조립, 체크섬, 재전송 타이머는 모두 OS 커널 몫이다. 대신 커널이 프로그램에게 *"이 표준 함수(시스템 콜) 창구로만 요청해"*라고 열어 주는 것이 **소켓 인터페이스**다.

| 단계 | POSIX 소켓 (Linux C/C++) | Rust `std::net` | 역할 |
| :--- | :--- | :--- | :--- |
| 생성·바인딩·대기 | `socket()` → `bind()` → `listen()` | `TcpListener::bind(addr)` | IP·포트에 소켓을 열고 연결 대기열 생성 |
| 연결 수락 | `accept()` | `listener.incoming()` / `accept()` | 3-way Handshake가 끝난 1:1 소켓 획득 |
| 연결 요청 (클라이언트) | `connect()` | `TcpStream::connect(addr)` | 서버로 SYN을 보내 연결 수립 |
| 송수신 | `read()`/`write()` (`recv()`/`send()`) | `Read` / `Write` 트레이트 | OS 버퍼를 통한 바이트 읽기·쓰기 |
| 타임아웃 제어 | `setsockopt(SO_RCVTIMEO / SO_SNDTIMEO)` | `set_read_timeout` / `set_write_timeout` | 응답 없는 연결의 무한 대기 방지 |
| 종료 | `close()` | `Drop` (스코프 종료 시 자동) | 커널 자원·FD 반환 |

### 2. "양방향 바이트 스트림"의 세 가지 의미

- **양방향(Full-Duplex)**: 소켓 하나마다 커널이 **송신 버퍼(Send Buffer)**와 **수신 버퍼(Receive Buffer)**를 따로 들고 있어, 송신과 수신을 동시에 수행할 수 있다.
- **바이트(Byte)**: TCP는 문자열·한글·JSON·이미지를 구분하지 않고 `0x00 ~ 0xFF` 바이트열만 줄 세워 옮긴다. 데이터 해석은 위쪽 프로그램의 몫이다.
- **스트림(경계가 없는 물줄기)**: TCP는 택배 상자가 아니라 수도관의 물줄기에 가깝다. **보낸 횟수와 받는 횟수가 일치하지 않는다.**

```text
송신 측:  send("HELLO")  →  send("WORLD")

수신 측 recv() 가능한 결과:
  - "HELLOWORLD"              (두 번 보낸 게 붙어서 도착)
  - "HEL" → "LOWO" → "RLD"    (중간에서 쪼개져 도착)
  - "HELLO" → "WORLD"         (우연히 그대로 도착)
```

> [!IMPORTANT]
> TCP가 바이트 스트림이기 때문에 `read()` 한 번으로 메시지 전체가 온다고 가정하면 반드시 버그가 난다. 개발 시에는 반드시 **구분자(`\n`, `\r\n\r\n`)** 또는 **길이 명시(`Content-Length`, 앞 4바이트 길이 헤더)**로 메시지 경계를 정해 두고(**프레이밍**), 필요한 길이만큼 반복해서 읽어야 한다.

## 3. 리눅스의 관문: 파일 디스크립터(File Descriptor, FD)

리눅스(Unix 계열)는 **“모든 것은 파일이다(Everything is a file)”**라는 철학을 따른다. 일반 디스크 파일, 디렉터리, 터미널, 파이프(`|`), 장치 파일(`/dev/*`), 그리고 **TCP/UDP 소켓까지 모두 파일 디스크립터(FD)라는 음이 아닌 정수 번호표**로 다룬다.

### 1. 프로세스 기본 FD 3개와 리다이렉션

리눅스 프로세스는 시작할 때부터 3개의 FD를 기본으로 열고 있으며, 이후 새 파일이나 소켓을 열면 사용하지 않는 가장 작은 빈 정수(보통 `3`번부터)를 할당받는다.

| FD 번호 | 이름 | 기본 연결 대상 | 역할 |
| :---: | :--- | :--- | :--- |
| `0` | `stdin` | 키보드(터미널) | 표준 입력 |
| `1` | `stdout` | 화면(터미널) | 표준 출력 |
| `2` | `stderr` | 화면(터미널) | 표준 에러 |

셸에서 흔히 쓰는 리다이렉션도 FD 번호표를 갈아 끼우는 문법이다.

```bash
# 1번(stdout)을 app.log로 보낸 뒤, 2번(stderr)도 1번이 가리키는 곳(app.log)으로 연결
./my-app > app.log 2>&1

# 반대로 순서를 바꾸면(2>&1 > app.log),
# 2번은 원래 터미널을 계속 가리킨 채 1번만 파일로 돌려 에러가 app.log에 안 남는다.
```

### 2. 실무·면접에서 자주 마주치는 FD 이슈 3가지

- **`Too many open files` (`EMFILE` / `ENFILE`)**: 통신이 끝난 소켓을 `close()` 하지 않거나(FD 누수) 동시 접속이 한도를 넘으면 새 연결을 열 수 없다. `EMFILE`은 프로세스 한도 초과(`ulimit -n`, 일반 셸은 보통 `1024`), `ENFILE`은 시스템 전체 한도 초과다. 운영 데몬은 보통 `systemd`의 `LimitNOFILE=` 옵션으로 넉넉히 올린다.
- **`rm`으로 로그를 지웠는데 `df -h` 용량이 안 줄어드는 현상**: `rm`은 파일 이름(디렉터리 엔트리)만 지운다. 프로세스가 FD를 계속 쥐고 있으면 커널의 참조 카운트가 0이 되지 않아 디스크 블록이 해제되지 않는다. 이때 `lsof +L1`로 삭제된 채 열려 있는 파일을 찾는다.
- **자원 해제와 `epoll`**: C/C++은 개발자가 직접 `close(fd)`를 챙겨야 하지만, Rust는 `File`·`TcpStream`의 `Drop` 트레이트(RAII)가 스코프 종료 시 자동으로 닫는다. 또한 Nginx나 `Tokio`는 Linux `epoll`에 수많은 소켓·파이프 FD를 등록해 두고 *"읽을 데이터가 들어온 FD만 깨워 줘"* 방식으로 적은 스레드로 수만 연결을 처리한다. *(일반 디스크 파일 FD는 Linux `epoll` 등록 시 `EPERM`을 반환한다.)*

## 4. 유저와 커널의 경계: 시스템 콜(`syscall`)

이제 `fd = 4`를 뚫고 더 밑으로 내려가 보자. 유저 프로그램이 `write(4, "hi", 2)`를 호출한다고 일반 함수처럼 바로 커널 코드로 점프할 수 없다. CPU는 보안과 격리를 위해 **유저 모드(x86_64 `Ring 3` / ARM64 `EL0`)**와 **커널 모드(`Ring 0` / `EL1`)**를 하드웨어 레벨에서 분리해 둔다.

1. 표준 라이브러리(`libc` 등)가 시스템 콜 번호와 인자(`fd`, 버퍼 주소, 길이)를 CPU 레지스터에 채운다.
2. 특수 명령어(x86_64 `syscall`, ARM64 `svc #0`)를 실행해 CPU 권한을 커널 모드로 전환한다.
3. 커널의 시스템 콜 핸들러가 권한·인자 유효성을 검사한 뒤 실제 작업을 수행한다.
4. 결과를 레지스터에 담고 다시 유저 모드로 복귀한다.

> [!TIP]
> 이 **권한 전환(컨텍스트 전환) + 유저↔커널 메모리 복사**는 일반 함수 호출보다 훨씬 비싸다. 고성능 서버에서 시스템 콜 호출 횟수를 줄이고 버퍼링을 잘 설계해야 하는 이유가 바로 여기에 있다.

## 5. 커널 내부: VFS에서 `struct sock`과 `sk_buff`까지

커널 공간에 진입하면 정수 `fd = 4`는 아래처럼 실제 C 구조체 포인터 체인을 타고 내려간다.

```text
[프로세스] struct task_struct
    └─ files (struct files_struct)
        └─ fdt (struct fdtable)
            └─ fd[4]  ──▶  struct file
                              ├─ f_count (참조 카운트)
                              ├─ f_op (struct file_operations: 함수 포인터 테이블)
                              └─ private_data  ──▶  struct socket (VFS ↔ 네트워크 어댑터)
                                                        └─ sk  ──▶  struct sock (TCP 엔진)
```

### 1. `struct file`과 `file_operations` (C로 만든 다형성)

리눅스가 파일과 소켓을 똑같이 `read()`/`write()`로 다룰 수 있는 진짜 비밀은 `struct file->f_op`(`struct file_operations`)에 있다. 일종의 **함수 포인터 테이블(vtable)**이라서, 디스크 파일이면 `ext4`용 함수가, 소켓이면 `socket_file_ops` 함수가 연결된다.

### 2. `struct socket` → `struct sock`

- `struct socket`: VFS 계층과 네트워크 계층 사이를 연결하는 얇은 래퍼다.
- `struct sock`: 네트워크 통신의 진짜 알맹이다. TCP 상태(`ESTABLISHED`, `TIME_WAIT` 등), 시퀀스/ACK 번호, 재전송 타이머, 혼잡 제어 알고리즘, 송·수신 큐가 모두 여기 들어 있다.

### 3. `struct sk_buff` (SKB)

데이터가 `TCP → IP → Ethernet` 계층을 거칠 때마다 매번 버퍼를 새로 할당해 복사하면 성능이 바닥을 친다. 리눅스 커널은 패킷을 **`struct sk_buff`** 구조체 하나로 감싸고, 앞쪽에 미리 비워 둔 여백(**`headroom`**)의 포인터만 앞으로 밀어(`skb_push`) TCP 헤더·IP 헤더·Ethernet 헤더를 순서대로 덧씌우며 내려보낸다.

## 6. 커널과 하드웨어의 경계: 링 버퍼 · MMIO · DMA · IRQ/NAPI

커널 네트워크 스택을 통과해 완성된 프레임은 `net_device`를 거쳐 **NIC 드라이버**로 넘어가고, 여기서부터는 운영체제와 하드웨어가 맞물리는 영역이다.

1. **디스크립터 링 버퍼(Ring Buffer)**: 드라이버가 RAM에 *"전송할 패킷의 메모리 주소와 길이"* 목록을 원형 큐로 유지한다.
2. **MMIO와 Doorbell**: 랜카드 내부의 제어 레지스터는 CPU의 메모리 주소 공간 일부에 매핑(Memory-Mapped I/O)되어 있다. 드라이버가 이 레지스터에 새 인덱스 값을 쓰며 **"Doorbell(초인종)"**을 울리면 NIC가 작업을 인지한다.
3. **DMA(Direct Memory Access)**: CPU가 패킷을 1바이트씩 옮기지 않는다. **NIC 하드웨어가 직접 PCIe 버스를 통해 RAM에서 데이터를 읽어 가거나(TX) 써 넣는다(RX).**
4. **인터럽트(IRQ / MSI-X)와 NAPI**: 송수신이 끝나면 NIC가 CPU에 인터럽트를 걸어 알린다. 다만 초당 수백만 패킷이 몰리면 인터럽트 처리만으로 CPU가 마비되기 때문에, Linux **NAPI**는 부하가 높을 때 인터럽트를 일시적으로 끄고 **폴링(Polling)**으로 전환해 링 버퍼를 한꺼번에 비워 낸다.

## 7. 최하단: MAC · PHY · 물리 신호

마지막으로 하드웨어 칩 내부에서 디지털 데이터가 실제 물리 신호로 바뀐다.

- **MAC(Media Access Control)**: Ethernet 프레임을 조립·해체하고, 목적지 MAC 주소 필터링과 오류 검출용 CRC(FCS)를 계산한다.
- **PHY(Physical Layer 칩)**: 디지털 비트(`0`/`1`)를 매체에 맞는 **구리 랜선의 전압 변화**, **광케이블의 빛**, **무선·위성 통신의 전파(RF)**로 변환해 내보낸다. 수신 측에서는 정확히 이 전체 과정이 **아래에서 위로 역순**으로 진행된다.

## 8. 더 로우레벨로 내려가는 기술들

일반 서비스 개발에서는 커널이 다 처리해 주지만, 패킷 캡처·방화벽·초고속 장비·임베디드 제어에서는 위 계층을 우회하거나 더 바닥을 직접 다룬다.

| 기술 / 인터페이스 | 파고드는 계층 | 주요 활용처 |
| :--- | :--- | :--- |
| **`AF_PACKET` (Raw Socket)** | TCP/IP 스택 우회, Ethernet 프레임 직접 접근 | `tcpdump`, Wireshark, 커스텀 프로토콜 |
| **`sendfile()` / `mmap()` / `io_uring`** | 시스템 콜 왕복·유저↔커널 데이터 복사 최소화(Zero-Copy) | 고성능 웹 서버, DB, 대용량 파일 전송 |
| **eBPF / XDP** | NIC 드라이버 수신 직후(`sk_buff` 할당 **전**) 실행 | 고속 DDoS 패킷 드롭, 커널 레벨 관측·L4 로드밸런싱 |
| **DPDK** | **Linux 커널 네트워크 스택 자체를 우회**(유저 공간 폴링) | 통신사 장비, 고속 라우터, 초저지연 시스템 |
| **Character Device (`/dev/*`)** | UART, SPI, I2C, CAN, GPIO 등 버스·레지스터 제어 | 임베디드 리눅스 센서·모터·통신 장비 제어 |

## 9. 터미널에서 직접 눈으로 확인해 보기

이론으로만 두지 않고 Linux 터미널에서 아래 명령어를 쳐 보면, 위에서 설명한 계층들이 실제로 동작하는 모습을 바로 확인할 수 있다.

```bash
# 1. 현재 셸($$)이 열어 둔 파일 디스크립터와 연결 대상 확인
ls -l /proc/$$/fd

# 2. 프로세스당 열린 FD 한도(소프트 리밋) 확인
ulimit -n

# 3. 삭제(rm)됐지만 아직 프로세스가 FD를 쥐고 있어 용량을 차지하는 파일 탐색
sudo lsof +L1

# 4. 현재 TCP 소켓 상태(LISTEN, ESTABLISHED, TIME_WAIT)와 PID 확인
ss -tanp

# 5. 특정 명령이 실제로 호출하는 네트워크 시스템 콜 추적 (socket, bind, connect 등)
strace -e trace=network curl -s http://127.0.0.1:8080/health > /dev/null
```

> [!WARNING]
> `strace`는 실행 중인 프로세스에 `ptrace`로 붙어 시스템 콜마다 일시 정지를 유발하므로 **운영 중인 고부하 서버에 함부로 붙이면 심각한 성능 저하**가 생긴다. 검증 환경에서 테스트하거나 운영 환경에서는 `ss`, `/proc`, eBPF 계열 도구를 우선 사용하는 편이 안전하다.

## 정리

Linux 소켓 통신을 한 줄로 압축하면 이렇게 이어진다.

```text
유저 공간의 정수 번호표(FD)
  → CPU 권한 전환(syscall)
  → 커널 자료구조(struct file → f_op → struct socket → struct sock)
  → 패킷 컨테이너(struct sk_buff)와 TCP/IP 스택
  → 링 버퍼·MMIO·DMA·IRQ/NAPI
  → MAC · PHY · 전기/빛/전파 신호
```

이 흐름을 머릿속에 한 번 그려 두면, 애플리케이션에서 발생한 `Too many open files`나 JSON 잘림 버그부터, 운영 환경의 `TIME_WAIT` 누적·L4 비대칭 라우팅·드라이버 병목까지 **모두 한 장의 지도 위에서 원인을 짚을 수 있다.**
