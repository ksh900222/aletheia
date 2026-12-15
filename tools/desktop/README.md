# 데스크톱 배포 파일 만들기

일반 사용자는 [앱 실행 안내](../../README.md#앱-파일-하나로-시작하기)를 참고하세요.
아래 절차는 개발자가 배포 파일을 다시 만드는 용도입니다.

## 빌드

저장소 루트에서 `npm run desktop:build`를 실행하면 `dist/`에 Windows x64 실행 파일, Ubuntu amd64 설치 패키지,
Apple Silicon Mac용 앱이 생깁니다. 전체 빌드는 macOS에서 Python 3.10 이상, Go 1.22 이상, npm, curl,
sips, iconutil, codesign을 사용합니다. 한 대상만 빌드할 때는 아래 명령 중 하나를 사용합니다.

```sh
npm run desktop:build -- win32-x64
npm run desktop:build -- linux-x64
npm run desktop:build -- darwin-arm64
```

Ubuntu 대상 패키지를 Linux에서 만들 때는 ImageMagick의 convert가 필요합니다.
[Debian 패키지 규격](https://manpages.debian.org/bookworm/dpkg-dev/deb.5.en.html)에 맞춰
실행 파일과 앱 메뉴 항목, 아이콘을 넣습니다. Windows 파일은 서명되지 않았으며 Mac 앱에는 로컬 서명만 적용합니다.

- `.desktop-build/`에 npm 운영 의존성을 새로 설치합니다. 설치 스크립트는 실행하지 않습니다.
- Node.js와 better-sqlite3 바이너리는 버전과 SHA-256을 `build.py`에 고정했습니다.
  버전을 올릴 때는 지원 CPU, Node ABI, 운영체제별 바이너리 및 체크섬을 함께 확인하세요.
- 패키지에는 소스, 공개 웹 파일, 런타임과 운영 의존성이 들어갑니다.
  사용자 DB, 팀 설정, 업로드, 개발자 도구는 배포 대상에서 제외합니다.
- 첫 실행 시 사용자의 앱 데이터 폴더 아래에 버전별로 런타임을 풉니다.
  실행 파일을 교체하기 전에 기존 앱을 종료합니다. `data/`와 `uploads/`는 유지됩니다.
  소스 설치용 Git 자동 업데이트는 패키지에 적용되지 않습니다.

## 검증

`npm test`로 포트 충돌, 중복 실행, 재시작과 저장 유지 검사를 실행합니다. 브라우저 검사에는 Playwright Chromium이 필요합니다.
패키지 실행 검사는 해당 OS에서 다음과 같이 실행합니다. Ubuntu에서는 먼저 deb를 설치합니다.

```sh
node tools/checks/desktop.cjs dist/Aletheia.app/Contents/MacOS/Aletheia
node tools/checks/desktop.cjs dist/Aletheia-Windows-x64.exe
node tools/checks/desktop.cjs /usr/bin/aletheia
```

검사는 임시 사용자 폴더에서 기본 브라우저 자동 열기와 공휴일 갱신을 끄고 실행합니다.
출시 전 실제 컴퓨터에서 기본 브라우저 연결과 앱 메뉴 동작도 확인하세요.
