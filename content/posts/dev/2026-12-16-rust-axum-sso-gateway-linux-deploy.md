+++
title = "Rust(Axum·Tokio) OAuth2·SSO 게이트웨이 프로토타입 구현 및 Linux(Apache2·systemd) 배포기"
date = 2026-12-16
description = "Rust와 Axum·Tokio로 경량 REST/JSON 인증 게이트웨이 프로토타입을 구현하고, Linux 환경에서 systemd 데몬 등록과 Apache2 리버스 프록시 연동 시 마주친 트러블슈팅을 정리한다."
draft = false

[taxonomies]
categories = ["Programming"]
tags = ["Rust", "Axum", "Linux", "systemd", "Apache2"]
authors = ["cocoparoma"]

[extra]
toc = true
+++

## 배경 및 설계 목표

여러 내부 웹 서비스가 각각 로그인과 세션을 따로 관리하면 계정 동기화와 접근 통제가 금세 복잡해진다. 이를 앞단에서 통합 처리하는 경량 **OAuth2·SSO 인증 게이트웨이** 구조를 직접 검증해 보기 위해 프로토타입을 구현했다.

런타임과 배포 환경은 아래 세 가지 기준을 두고 설계했다.

1. **단일 바이너리 & 낮은 리소스 점유**: JVM이나 Node.js 런타임 설치 없이 Linux 서버에 바이너리 하나만 올려 바로 구동할 수 있도록 **Rust(`Axum` + `Tokio`)**를 선택했다.
2. **명확한 RESTful·JSON 인터페이스**: 헬스체크, 인증 콜백, 토큰 검증 응답을 표준 JSON 스키마로 일관되게 처리한다.
3. **Linux 표준 서비스화**: 개발용 터미널에서 실행하고 끝내는 대신, `systemd` 데몬과 `Apache2` 리버스 프록시까지 붙여 실제 리눅스 운영 구조를 그대로 검증한다.

### 전체 요청 흐름

```text
[Client (HTTPS :443)]
        │
        ▼
[Apache2 Reverse Proxy]  ── TLS 종단 & X-Forwarded-* 헤더 주입
        │  (127.0.0.1:3000)
        ▼
[Rust Axum SSO Gateway]  ── systemd 관리 / OAuth2 콜백 & 토큰 검증
        │
        ▼
[Upstream Services]      ── 인증된 사용자 컨텍스트 헤더 전달
```

## 핵심 구현: Axum 라우터와 Graceful Shutdown

게이트웨이 프로토타입에서는 `Arc<AppState>`로 OAuth2 설정과 HTTP 클라이언트를 공유하고, `serde`를 통해 REST/JSON 응답을 직렬화한다.

특히 Linux 데몬으로 운영할 때 놓치기 쉬운 부분이 **Graceful Shutdown**이다. `systemd`가 서비스를 재시작하거나 중지할 때 `SIGTERM` 시그널을 보내는데, 애플리케이션이 이를 받아 처리하지 않으면 진행 중인 인증 요청이 강제 종료되거나 타임아웃 대기(기본 90초)가 발생한다.

```rust
use axum::{
    extract::State,
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use std::{net::SocketAddr, sync::Arc};
use tokio::signal;

#[derive(Clone)]
struct AppState {
    issuer_url: String,
    client_id: String,
}

#[derive(Serialize)]
struct HealthResponse {
    status: &'static str,
    issuer: String,
}

#[derive(Deserialize)]
struct VerifyRequest {
    access_token: String,
}

#[derive(Serialize)]
struct VerifyResponse {
    active: bool,
    subject: Option<String>,
}

async fn health_check(State(state): State<Arc<AppState>>) -> impl IntoResponse {
    (
        StatusCode::OK,
        Json(HealthResponse {
            status: "ok",
            issuer: state.issuer_url.clone(),
        }),
    )
}

async fn verify_token(
    State(_state): State<Arc<AppState>>,
    Json(payload): Json<VerifyRequest>,
) -> impl IntoResponse {
    if payload.access_token.trim().is_empty() {
        return (
            StatusCode::UNAUTHORIZED,
            Json(VerifyResponse {
                active: false,
                subject: None,
            }),
        );
    }

    // 실제 구현에서는 JWKS 캐시 검증 또는 OAuth2 Introspection 엔드포인트 호출
    (
        StatusCode::OK,
        Json(VerifyResponse {
            active: true,
            subject: Some("verified-user".to_string()),
        }),
    )
}

async fn shutdown_signal() {
    let ctrl_c = async {
        signal::ctrl_c()
            .await
            .expect("Ctrl+C 시그널 핸들러 등록 실패");
    };

    #[cfg(unix)]
    let terminate = async {
        signal::unix::signal(signal::unix::SignalKind::terminate())
            .expect("SIGTERM 핸들러 등록 실패")
            .recv()
            .await;
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => {},
        _ = terminate => {},
    }
}

#[tokio::main]
async fn main() {
    let state = Arc::new(AppState {
        issuer_url: std::env::var("OAUTH_ISSUER_URL")
            .unwrap_or_else(|_| "https://auth.example.local".into()),
        client_id: std::env::var("OAUTH_CLIENT_ID")
            .unwrap_or_else(|_| "sso-gateway".into()),
    });

    let app = Router::new()
        .route("/health", get(health_check))
        .route("/api/v1/auth/verify", post(verify_token))
        .with_state(state);

    let addr = SocketAddr::from(([127, 0, 0, 1], 3000));
    let listener = tokio::net::TcpListener::bind(addr).await.unwrap();

    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .unwrap();
}
```

> [!TIP]
> 바이너리는 반드시 `127.0.0.1:3000` 루프백 인터페이스에만 바인딩한다. 외부 트래픽은 앞단의 `Apache2` 리버스 프록시만 통과하도록 제한해야 인증 우회나 포트 직접 노출을 막을 수 있다.

## Linux 배포 1: `systemd` 서비스 등록

릴리즈 빌드(`cargo build --release`)로 생성한 단일 바이너리를 `/usr/local/bin/sso-gateway`에 배치하고, 환경 변수와 전용 서비스 계정을 분리해 `systemd` 유닛을 작성한다.

```bash
# 전용 시스템 계정 생성 (로그인 셸 비활성화)
sudo useradd --system --no-create-home --shell /usr/sbin/nologin ssogw

# 바이너리 배치 및 권한 설정
sudo install -m 755 target/release/sso-gateway /usr/local/bin/sso-gateway
sudo mkdir -p /etc/sso-gateway
```

민감한 OAuth2 클라이언트 시크릿 등은 유닛 파일에 직접 적지 않고 권한이 제한된 환경 변수 파일(`/etc/sso-gateway/env`, `600`)로 분리한다.

```ini
# /etc/systemd/system/sso-gateway.service
[Unit]
Description=Rust Axum OAuth2 SSO Gateway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=ssogw
Group=ssogw
EnvironmentFile=/etc/sso-gateway/env
ExecStart=/usr/local/bin/sso-gateway
Restart=on-failure
RestartSec=3

# 최소 권한 및 샌드박싱 옵션
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

유닛을 등록하고 정상 기동 및 로그를 확인한다.

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now sso-gateway
sudo systemctl status sso-gateway --no-pager
journalctl -u sso-gateway -f
```

## Linux 배포 2: Apache2 리버스 프록시 연동

TLS(HTTPS) 종단과 정적 리소스·경로 분기를 담당하는 `Apache2`에서 `mod_proxy`, `mod_proxy_http`, `mod_headers` 모듈을 활성화하고 가상 호스트를 구성한다.

```apache
<VirtualHost *:443>
    ServerName gateway.example.local

    SSLEngine on
    SSLCertificateFile /etc/ssl/certs/gateway.crt
    SSLCertificateKeyFile /etc/ssl/private/gateway.key

    # 원본 Host 헤더 및 HTTPS 스킴 정보 전달
    ProxyPreserveHost On
    RequestHeader set X-Forwarded-Proto "https"
    RequestHeader set X-Forwarded-Port "443"

    ProxyPass        / http://127.0.0.1:3000/ retry=0 timeout=30
    ProxyPassReverse / http://127.0.0.1:3000/

    ErrorLog  /var/log/apache2/sso-gateway-error.log
    CustomLog /var/log/apache2/sso-gateway-access.log combined
</VirtualHost>
```

설정 문법을 검증한 뒤 리로드한다.

```bash
sudo apachectl configtest
sudo systemctl reload apache2
```

## 배포 중 마주친 트러블슈팅 포인트

### 1. OAuth2 `redirect_uri` 프로토콜 불일치 (`http://` vs `https://`)

- **증상**: 클라이언트는 HTTPS로 접속했는데, Rust 게이트웨이가 OAuth2 인증 서버로 넘기는 `redirect_uri`가 `http://`로 생성되어 `invalid_redirect_uri` 오류가 발생했다.
- **원인**: `Apache2`가 TLS를 종단하고 백엔드에는 일반 HTTP(`127.0.0.1:3000`)로 전달하기 때문에, 애플리케이션이 원본 요청 스킴을 HTTP로 인식한 것이다.
- **해결**: `Apache2` 설정에 `ProxyPreserveHost On`과 `RequestHeader set X-Forwarded-Proto "https"`를 추가하고, 게이트웨이에서도 `X-Forwarded-Proto` 헤더 또는 명시적 환경 변수(`PUBLIC_BASE_URL`)를 기준으로 콜백 URL을 조합하도록 수정했다.

### 2. 리버스 프록시 구간 `503 Service Unavailable` (SELinux 차단)

- **증상**: `curl http://127.0.0.1:3000/health`는 정상 응답하는데, `Apache2`를 경유해 호출하면 `503` 에러와 함께 `Permission denied: AH00957: HTTP: attempt to connect to 127.0.0.1:3000 failed` 로그가 찍혔다.
- **원인**: RHEL/Rocky Linux 계열처럼 SELinux가 Enforcing 모드인 환경에서는 기본적으로 웹 서버(`httpd`) 프로세스의 아웃바운드 네트워크 연결이 차단된다.
- **해결**: SELinux를 끄지 않고 필요한 불리언 정책만 영구 허용했다.

```bash
sudo setsebool -P httpd_can_network_connect 1
```

> [!WARNING]
> 프록시 연동이 안 된다고 `setenforce 0`으로 SELinux 전체를 꺼버리는 것은 보안상 매우 위험하다. `ausearch -m avc -ts recent`로 차단 로그를 먼저 확인하고 필요한 불리언(`httpd_can_network_connect`)만 정확히 여는 습관이 중요하다.

### 3. `systemctl restart` 시 종료 지연 문제

- **증상**: 초기 구현에서 `systemctl restart sso-gateway`를 실행하면 즉시 재시작되지 않고 한참 멈춰 있다가 강제 종료(`SIGKILL`)되었다.
- **원인**: `axum::serve`에 `SIGTERM` 핸들러가 연결되어 있지 않거나, 연결된 Keep-Alive 커넥션이 정리되지 않은 상태에서 대기했기 때문이다.
- **해결**: `tokio::signal::unix::SignalKind::terminate()`를 `with_graceful_shutdown`에 연결한 뒤부터는 `systemctl restart`가 1초 이내로 깔끔하게 떨어지는 것을 확인했다.

## 마무리 및 회고

단순히 로컬에서 `cargo run`으로 띄워보는 것과, 실제 Linux 환경에서 **단일 바이너리 → `systemd` 샌드박싱 데몬 → `Apache2` 리버스 프록시**까지 연결해 보는 것 사이에는 꽤 큰 차이가 있었다.

특히 `X-Forwarded-Proto` 헤더 처리, `SIGTERM` 기반 Graceful Shutdown, SELinux 네트워크 정책처럼 **애플리케이션 코드와 OS/인프라 경계에서 발생하는 이슈**들을 직접 밟아보면서 두 계층을 함께 이해하는 것이 왜 중요한지 체감할 수 있었다.