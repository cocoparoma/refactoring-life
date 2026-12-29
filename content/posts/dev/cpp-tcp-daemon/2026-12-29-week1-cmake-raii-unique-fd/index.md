+++
title = "[C++ 학습기록 1] WSL2 C++ 개발 환경 구축"
date = 2026-12-29
description = "Embedded Linux 환경에서 동작하는 TCP/epoll 기반 장비 제어 데몬을 Modern C++17로 구현하는 5주 프로젝트 1주차 기록. WSL2 빌드·검증 환경 구축, CMake 설정, UniqueFd RAII 래퍼 구현과 Valgrind FD 누수 검증 결과를 정리한다."
draft = false

[taxonomies]
categories = ["Programming"]
tags = ["C++17", "CMake", "RAII", "Linux", "Valgrind"]
authors = ["cocoparoma"]

[extra]
toc = true
+++

## 1. 프로젝트 시작 배경

Embedded Linux 환경에서 외부 장비와 통신하고 상태를 제어하는 **TCP / `epoll` 기반 장비 제어 데몬**을 Modern C++17로 직접 구현해 보는 5주 프로젝트를 시작했다.

최근에는 Rust로 시스템 도구나 비동기 네트워크 서버를 작성하는 경우가 많았지만, 실제 현장 장비·임베디드 리눅스 영역에서는 여전히 C/C++ 코드베이스가 주류다. 이번 프로젝트는 단순한 문법 복습이 아니라, **메모리·파일 디스크립터(FD) 누수 없이 `systemd` 데몬으로 안정적으로 돌아가는 C++17 네트워크 서버**를 단계별로 만들고 검증하는 데 목적이 있다.

1주차의 목표는 두 가지다.

1. WSL2(Ubuntu 24.04) 위에 C++17 빌드·디버깅·누수 검증 툴체인과 CMake 기반 프로젝트 뼈대 구축
2. Linux 소켓·파이프 FD를 안전하게 감싸는 **RAII 래퍼(`UniqueFd`)** 구현 및 Valgrind `--track-fds=yes` 검증

---

## 2. WSL2(Ubuntu 24.04) 개발·검증 환경 구축

네트워크 데몬은 컴파일만 된다고 끝이 아니라, 런타임 디버깅과 메모리·FD 누수 검증 도구가 처음부터 갖춰져 있어야 한다. WSL2(Ubuntu 24.04 LTS)에 아래 5가지 도구를 설치하고 버전을 확인했다.

| 도구 | 설치 확인 버전 | 프로젝트 내 역할 |
| :--- | :--- | :--- |
| **`g++`** | `13.3.0` | C++17 소스 컴파일 및 엄격한 경고 검사 |
| **`make`** (`build-essential`) | `4.3` | CMake가 생성한 Makefile 기반 실제 빌드 수행 |
| **`cmake`** | `3.28.3` | 컴파일러 옵션·인클루드 경로·타깃을 선언적으로 관리 |
| **`gdb`** | `15.1` | 세그폴트·데드락 등 런타임 크래시 스택 추적 및 디버깅 |
| **`valgrind`** | `3.22.0` | 힙 메모리 누수 및 열린 파일 디스크립터(`--track-fds=yes`) 검증 |

![WSL2 Ubuntu 24.04 환경에서 Valgrind 설치 및 버전 확인](01-env-valgrind-install.png)

### `CMakeLists.txt` 구성과 Out-of-Source 빌드

프로젝트 루트의 `CMakeLists.txt`에서는 C++17 표준을 강제하고, GNU 전용 확장 문법을 꺼서 이식성을 높였다. 또한 사소한 타입 변환이나 미사용 변수 경고가 잠재 버그로 남지 않도록 `-Wall -Wextra -Werror`를 기본 컴파일 옵션으로 걸었다.

```cmake
cmake_minimum_required(VERSION 3.20)
project(cpp_tcp_daemon LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_executable(cpp-tcp-daemon
	src/main.cpp
)

target_include_directories(cpp-tcp-daemon PRIVATE
	${CMAKE_CURRENT_SOURCE_DIR}/include
)

target_compile_options(cpp-tcp-daemon PRIVATE
	-Wall
	-Wextra
	-Werror
)
```

빌드는 소스 트리를 더럽히지 않도록 **아웃오브소스(out-of-source)** 방식으로 `build/` 디렉터리를 분리해 수행한다.

```bash
# 1. 현재 디렉터리(.)를 소스로, build/에 빌드 파일 생성
cmake -S . -B build

# 2. 타깃 컴파일 및 링크
cmake --build build

# 3. 바이너리 실행
./build/cpp-tcp-daemon
```

![CMake out-of-source 첫 빌드 성공 및 cpp-tcp-daemon 실행 로그](02-cmake-first-build.png)

`GNU 13.3.0` 인식과 함께 `cpp-tcp-daemon C++17 Build OK` 출력까지 깔끔하게 확인했다.

---

## 3. `UniqueFd` RAII 래퍼 구현과 Rust `Drop` 비교

Linux에서 소켓, 파이프, `epoll` 인스턴스는 모두 정수형 파일 디스크립터(`int fd`)로 다뤄진다. 에러 분기마다 수동으로 `::close(fd)`를 챙기다 보면 예외나 조기 `return` 경로에서 FD 누수(`Too many open files`)가 쉽게 발생한다.

이를 원천 차단하기 위해 `include/unique_fd.hpp`에 **단독 소유권(Move-only) RAII 래퍼 `UniqueFd`**를 작성했다.

```cpp
#pragma once

#include <unistd.h>
#include <utility>

class UniqueFd {
public:
    static constexpr int kInvalidFd = -1;

    UniqueFd() noexcept = default;
    explicit UniqueFd(int fd) noexcept : fd_(fd) {}

    ~UniqueFd() { reset(); }

    UniqueFd(const UniqueFd&) = delete;
    UniqueFd& operator=(const UniqueFd&) = delete;

    UniqueFd(UniqueFd&& other) noexcept : fd_(std::exchange(other.fd_, kInvalidFd)) {}

    UniqueFd& operator=(UniqueFd&& other) noexcept {
        if (this != &other) {
            reset();
            fd_ = std::exchange(other.fd_, kInvalidFd);
        }
        return *this;
    }

    int get() const noexcept { return fd_; }
    bool valid() const noexcept { return fd_ >= 0; }
    explicit operator bool() const noexcept { return valid(); }

    int release() noexcept { return std::exchange(fd_, kInvalidFd); }

    void reset(int new_fd = kInvalidFd) noexcept {
        if (fd_ >= 0) {
            ::close(fd_);
        }
        fd_ = new_fd;
    }

private:
    int fd_{kInvalidFd};
};
```

### 핵심 설계 포인트

- **복사 금지 (`= delete`)**: 두 객체가 같은 `fd` 번호를 공유하면 소멸자에서 `::close()`가 두 번 호출되는 Double Close 버그가 난다. 복사 생성자와 복사 대입 연산자를 삭제해 컴파일 타임에 차단했다.
- **이동 전용 (`noexcept` + `std::exchange`)**: 이동 시 `other.fd_`를 `kInvalidFd(-1)`로 즉시 비워 주어야 원본 객체가 소멸할 때 새 소유자의 FD를 닫아 버리는 사고를 막는다.
- **자기 대입 방어 (`this != &other`)**: 이동 대입 시 기존에 쥐고 있던 FD를 `reset()`으로 안전하게 닫은 뒤 새 FD를 인계받는다.

### Rust의 `Drop` / Move와 비교해 느낀 차이점

Rust로 `OwnedFd`나 `TcpStream`을 다룰 때와 가장 크게 체감한 차이는 **“이동(move) 이후 원본 객체의 생명주기”**였다.

- **Rust**: 소유권이 이동되면 컴파일러(Borrow Checker)가 이동된 원본 변수에 대한 접근 자체를 **컴파일 타임에 에러로 차단**하고, 원본에 대해 `Drop`도 호출하지 않는다.
- **Modern C++17**: `std::move`는 실제로 소유권을 강제 회수하는 문법이 아니라 rvalue 참조 캐스팅일 뿐이다. 이동 이후에도 **원본 객체는 스코프가 끝날 때까지 살아 있고 소멸자도 정상 호출**된다.

> [!IMPORTANT]
> C++에서 이동 가능한 RAII 타입을 만들 때는 반드시 **"비어 있는 무효 상태(`kInvalidFd = -1`)"를 명시적으로 정의**하고, 이동 시 원본을 무효화(`std::exchange`)하며, 소멸자(`reset()`)에서 유효성(`fd_ >= 0`)을 검사하는 방어 로직이 필수다.

---

## 4. `pipe()` 소유권 이동 테스트 & Valgrind `--track-fds=yes` 검증

구현한 `UniqueFd`가 실제로 소유권 이동과 자동 정리를 정확히 수행하는지 확인하기 위해, `src/main.cpp`에서 POSIX `::pipe()`로 읽기/쓰기 FD 쌍을 생성하고 쓰기 쪽 FD를 `std::move`로 넘긴 뒤 데이터를 주고받는 테스트를 작성했다.

```cpp
#include "unique_fd.hpp"

#include <iostream>
#include <unistd.h>
#include <utility>

int main() {
    int fds[2]{-1, -1};
    if (::pipe(fds) != 0) {
        std::perror("pipe");
        return 1;
    }

    UniqueFd read_end(fds[0]);
    UniqueFd write_end(fds[1]);

    UniqueFd moved_write = std::move(write_end);
    if (write_end.valid() || !moved_write.valid()) {
        std::cerr << "move failed\n";
        return 1;
    }

    const char msg[] = "ok";
    if (::write(moved_write.get(), msg, sizeof(msg)) < 0) {
        std::perror("write");
        return 1;
    }

    char buf[16]{};
    const ssize_t n = ::read(read_end.get(), buf, sizeof(buf));
    if (n <= 0) {
        std::perror("read");
        return 1;
    }

    std::cout << "UniqueFd pipe test ok: " << buf << "\n";
    return 0;
}
```

### Before: `release()`로 의도적 FD 누수 재현

검증 도구가 실제로 FD 누수를 정확히 잡아내는지 먼저 확인하기 위해, 쓰기 끝단에서 `moved_write.release()`를 호출해 RAII 소유권을 의도적으로 포기한 뒤 `valgrind --track-fds=yes ./build/cpp-tcp-daemon`을 실행했다.

![Before: release() 호출로 FD 4번 파이프 누수가 감지된 Valgrind 출력](03-valgrind-fd-leak-before.png)

- `FILE DESCRIPTORS: 4 open (3 std) at exit.`
- 표준 입출력(`0`, `1`, `2`) 외에 **`Open file descriptor 4`**가 `pipe (pipe.c:29)`에서 열려 닫히지 않은 채 프로세스가 종료된 것을 정확히 포착했다.

### After: `UniqueFd` 소멸자 자동 정리 검증

의도적인 `release()` 호출을 제거하고 `UniqueFd` 소멸자가 스코프 종료 시 양쪽 FD를 모두 회수하도록 다시 빌드해 Valgrind로 검증했다.

![After: UniqueFd 적용 후 FD 누수 0건 및 메모리 오류 0건을 통과한 Valgrind 출력](04-valgrind-fd-clean-after.png)

- `FILE DESCRIPTORS: 3 open (3 std) at exit.` (표준 입출력 3개만 남고 파이프 FD 2개 모두 정상 해제)
- `All heap blocks were freed -- no leaks are possible`
- `ERROR SUMMARY: 0 errors from 0 contexts`

---

## 5. 1주차 정리 및 2주차 예고

1주차에는 WSL2 빌드·검증 파이프라인과 CMake C++17 기본 구조, 그리고 앞으로 소켓·`epoll`·타이머·시그널 FD를 모두 안전하게 감쌀 핵심 기반인 `UniqueFd`를 완성하고 Valgrind로 누수 0건까지 검증했다.

다음 **2주차**에는 이 `UniqueFd` 위에 실제 **POSIX TCP 소켓(`socket` / `bind` / `listen` / `accept`) 기반 1:1 통신**을 올리고, TCP 바이트 스트림 특성(Partial Read/Write)에 대응하는 **길이 헤더 기반 패킷 프레이밍**을 구현할 예정이다.
