+++
title = "Zola 0.23 + Duckquill 블로그 구축 및 커스텀 사이드바·한글 타이포그래피 적용기"
date = 2026-12-16
description = "기존 Prism 테마에서 Zola 0.23.6과 Duckquill 테마로 마이그레이션하고, 한국어 i18n, 왼쪽 고정 사이드바, Pretendard 폰트 및 GitHub Actions 자동 배포까지 구축한 과정을 기록한다."
draft = false

[taxonomies]
categories = ["Zola"]
tags = ["Zola", "Duckquill", "GitHub Pages", "CSS", "Blog"]
authors = ["cocoparoma"]

[extra]
toc = true
+++

## 배경 및 테마 선정 과정

기존 블로그는 Zola `0.22.1` + `prism` 테마 조합으로 운영하고 있었다. 하지만 기술 문서를 본격적으로 쌓아가기에는 목차(TOC), 검색, 다크/라이트 모드, 가독성 면에서 한계가 있어 테마 마이그레이션을 진행했다.

1. 처음에는 문서화와 기능 완성도가 높은 `tabi` 테마로 전환해 테스트했다.
2. 이후 더 모던한 카드 UI와 부드러운 포인트 컬러 시스템, Fuse.js 기반 검색을 기본 지원하는 **Duckquill** 테마로 최종 결정했다.
3. 최신 Duckquill이 Zola `0.23`(Tera 2) 기반 컴포넌트 구조를 요구함에 따라, 로컬 Zola와 GitHub Actions 배포 파이프라인도 **`0.23.6`**으로 함께 업그레이드했다.

## 1. Zola 0.23.6 업그레이드 및 서브모듈 전환

로컬 Windows 환경에서는 `winget`으로 Zola를 최신 버전으로 올렸고, 기존 테마 서브모듈을 완전히 정리한 뒤 Codeberg 공식 저장소에서 `duckquill`을 서브모듈로 추가했다.

```powershell
# 로컬 Zola 업그레이드 (0.22.1 -> 0.23.6)
winget upgrade --id getzola.zola
zola --version

# Duckquill 테마 서브모듈 추가
git submodule add https://codeberg.org/daudix/duckquill.git themes/duckquill
```

GitHub Pages 자동 배포 워크플로(`.github/workflows/deploy.yml`)에서도 서브모듈 재귀 체크아웃과 Zola 버전 고정을 함께 맞췄다.

{% raw %}
```yaml
steps:
  - name: Checkout
    uses: actions/checkout@v4
    with:
      submodules: recursive
  - name: Build and Deploy
    uses: shalzz/zola-deploy-action@v0.23.6
    env:
      GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
```
{% endraw %}

> [!TIP]
> `shalzz/zola-deploy-action`은 별도 환경변수가 아니라 **액션 태그(`@v0.23.6`)**로 Zola 버전을 지정한다. 로컬 버전과 CI 버전을 일치시켜 두면 빌드 환경 차이로 인한 오류를 예방할 수 있다.

## 2. Duckquill 기본 설정과 한국어 UI 구성

`zola.toml`에서는 Duckquill 규격에 맞춰 아래 핵심 옵션을 구성했다.

- **검색 (`fuse_json`)**: 별도 언어별 Stemmer 스크립트 없이도 한국어·영문 혼합 검색이 안정적으로 동작한다.
- **코드 하이라이팅 (`style = "class"`)**: `solarized-light` / `solarized-dark` 조합으로 라이트·다크 모드 전환 시 코드 블록 테마도 자연스럽게 연동된다.
- **포인트 컬러 & 파비콘**: 블로그 아이덴티티에 맞춰 클로버 그린(`#16a34a` / 다크 `#4ade80`)과 `🍀` 이모지 파비콘을 적용했다.

```toml
[search]
index_format = "fuse_json"

[markdown.highlighting]
light_theme = "solarized-light"
dark_theme = "solarized-dark"
style = "class"
error_on_missing_language = false
```

Duckquill은 기본적으로 `i18n/ko.toml`을 포함하지 않기 때문에, 저장소 루트에 `i18n/ko.toml`을 직접 추가해 상단 메뉴, 읽기 시간(`$NUMBER분 읽기`), 작성일(`%Y-%m-%d`), 검색·목차·코드 복사 버튼까지 전체 UI를 한국어화했다.

## 3. 왼쪽 고정 사이드바 구현과 트러블슈팅

Duckquill의 CSS(`_general.scss`)에는 이미 데스크톱 3단 그리드(`"sidebar main ."`)가 정의되어 있다. 이를 활용해 `templates/base.html`과 `templates/partials/sidebar.html`을 작성하고, 아래 6가지 위젯을 한 번에 담았다.

- 프로필 카드 (`cocoparoma`, 소개·GitHub 링크)
- 포스트 페이지 자동 연동 **목차(TOC)**
- 시리즈·폴더 메뉴 (`Diary`, `Infra`, `Logs`)
- 카테고리 목록 및 글 개수
- 최근 글 5개
- 전체 태그 칩

평소에는 `opacity: 0.45`로 은은하게 두어 본문 집중도를 높이고, 마우스를 올리면 `opacity: 1`로 선명해지도록 `static/sidebar.css`를 구성했다.

구현 과정에서 마주한 세 가지 트러블슈팅은 다음과 같다.

### 트러블슈팅 1: Tera 2에서 `slice` 필터 미지원
Zola 0.23에 도입된 Tera 2에서는 기존 `posts_section.pages | slice(end=5)` 문법이 `Unknown filter 'slice'` 오류를 발생시켰다. 루프 인덱스로 제한하는 방식으로 수정해 해결했다.

{% raw %}
```jinja2
{%- for post in posts_section.pages %}
  {%- if loop.index0 < 5 %}
    <li><a href="{{ post.permalink | safe }}">{{ post.title }}</a></li>
  {%- endif %}
{%- endfor %}
```
{% endraw %}

### 트러블슈팅 2: `<aside>` 태그와 테마 기본 CSS 충돌
초기에는 시맨틱 태그로 `<aside id="sidebar">`를 사용했는데, 데스크톱 화면에서 사이드바 너비가 105px로 극단적으로 좁아지며 글자가 세로로 깨지는 문제가 발생했다. 확인 결과 Duckquill의 `_typography.scss`에 `aside { float: right; width: 30%; }` 규칙이 전역으로 걸려 있었다.

`<div id="sidebar" role="complementary">`로 태그를 교체하자 3단 그리드의 왼쪽 영역(`264px`)을 정상적으로 차지하게 되었다.

### 트러블슈팅 3: 하위 폴더(`infra/`, `logs/`)에 글 목록이 비어 보이는 문제
Duckquill의 기본 `section.html`은 `_index.md` 본문만 출력하고 하위 페이지 목록을 렌더링하지 않는다. 모든 하위 시리즈 폴더의 `_index.md`에 아래와 같이 `article_list.html`과 `transparent = true`를 명시해 해결했다.

```toml
+++
title = "Infra"
sort_by = "date"
transparent = true
template = "article_list.html"
page_template = "article.html"
paginate_by = 5
+++
```

## 4. 한글 기술 블로그 타이포그래피 다듬기

실제 긴 기술 글을 올려 확인해 보니, 영문 기준 기본 스타일에서 몇 가지 아쉬운 점이 보였다. 이를 `static/sidebar.css`와 `zola.toml` CSP 설정으로 함께 개선했다.

- **본문 최대 너비 확대**: `--container-width`를 `45rem`(`720px`) → **`52.5rem`(`840px`)**으로 넓혀 코드 블록과 표의 가독성을 확보했다.
- **한글 어절 줄바꿈**: `word-break: keep-all;`을 적용해 제목이나 목차가 단어 중간에서 끊기는 현상을 방지했다.
- **Pretendard Variable 적용**: jsDelivr CDN의 동적 서브셋을 로드하고 `zola.toml`의 CSP(`font-src`, `style-src`)에 `https://cdn.jsdelivr.net`을 허용했다.
- **포스트 제목(`#heading h1`) 비율 조정**: `font-size: clamp(1.75rem, 2.8vw, 2.2rem)`과 `text-wrap: balance`를 적용해 긴 한글 제목도 2줄 이내로 단정하게 떨어지도록 다듬었다.
- **사이드바 스크롤바 숨김**: 휠 스크롤은 유지하되 `scrollbar-width: none` / `::-webkit-scrollbar { display: none }`으로 시각적 잡음을 제거했다.

## 마무리

이제 로컬에서 마크다운으로 글을 작성하고 `main` 브랜치에 푸시하기만 하면 1~2분 안에 자동으로 빌드·배포되는 깔끔한 블로그 기반이 완성되었다. 앞으로 이 `Logs` 폴더에는 블로그 개선 기록과 작업 일지를, `Infra`와 `Diary` 폴더에는 실무 트러블슈팅과 회고를 차곡차곡 쌓아 나갈 예정이다.
