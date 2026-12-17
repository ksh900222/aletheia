# 데스크톱 배포 파일 만들기

일반 사용자는 [앱 실행 안내](../../README.md#앱-파일-하나로-시작하기)를 참고하세요.
아래 절차는 개발자가 배포 파일을 다시 만드는 용도입니다.

## 빌드

저장소 루트에서 `npm run desktop:build`를 실행하면 `dist/`에 Windows x64 실행 파일, Ubuntu amd64 설치 패키지,
Apple Silicon Mac용 앱과 배포용 ZIP이 생깁니다. ZIP 안의 앱 버전과 실행 파일을 빌드 결과와 대조합니다. 전체 빌드는 macOS에서 Python 3.10 이상, Go 1.22 이상, npm, curl,
sips, iconutil, codesign을 사용합니다. 한 대상만 빌드할 때는 아래 명령 중 하나를 사용합니다.

```sh
npm run desktop:build -- win32-x64
npm run desktop:build -- linux-x64
npm run desktop:build -- darwin-arm64
```

Windows와 Ubuntu용 파일을 Linux에서 만들 때는 ImageMagick의 convert가 필요합니다.
Windows 빌드는 Go로 go-winres v0.3.3을 실행해 `public/favicon.jpeg`에서 만든 다중 해상도 아이콘과 버전 정보를 EXE에 포함합니다. Ubuntu는 같은 아이콘을 설치 후 앱 메뉴에서 사용합니다. 다운로드 폴더의 DEB 아이콘은 파일 관리자가 정합니다.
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

## 업데이트 배포

1. 새 정식 버전에 맞춰 package.json과 package-lock.json의 버전을 함께 올립니다. 세 부분이 모두 정수인 버전을 사용하세요.
2. `npm run source:build`는 기존 Git 설치용 독립 실행 스크립트 3개를 `dist/`에 생성합니다. Git 설치는 공식 main을 확인합니다.
3. `npm run desktop:release`는 세 OS의 앱을 빌드하고 `dist/updates/`에 플랫폼별 JSON과 ZIP을 만듭니다.
   앱은 `tools/desktop/update-key.hex`의 공개 키로 대상과 버전, SHA-256에 대한 Ed25519 서명을 확인합니다.
   서명에 필요한 개인 키는 기본적으로 `~/.config/aletheia-release/signing.pem`에 있으며
   `ALETHEIA_SIGNING_KEY`로 별도 경로를 지정할 수 있습니다. 개인 키는 안전한 외부 장소에 백업하고 저장소와 릴리스에 넣지 마세요.
   기존 앱은 다른 공개 키로 서명한 업데이트를 수락하지 않습니다. 키 또는 Go 실행기의 교체에는 신규 설치 파일이 필요합니다.
4. 최종 EXE와 DEB 빌드 후 `npm run migration:build`를 실행합니다. 두 파일의 SHA-256과 현재 버전으로 `dist/Migrate-Aletheia.cmd`, `dist/Migrate-Aletheia.sh`, `dist/Migration-SHA256SUMS.txt`를 만듭니다. 앱을 다시 빌드하면 전환 파일도 재생성하세요. 배포 전에 이전 소스 설치 사본과 같은 버전의 배포 파일로 전환을 검증합니다.
5. 테스트 후 main과 릴리스를 배포합니다. 최신 정식 GitHub Release에 `dist/updates/`의 여섯 파일을
   원래 이름 그대로 개별 첨부합니다. 새 설치용 앱과 첫 업데이트 스크립트, 전환 도구와 검증 파일도 함께 제공합니다.
   빌드만으로 GitHub에 공개되지 않습니다. 새 버전이 확인되면 사용자 폴더에 설치하고 임시 데이터로 먼저 검사합니다.
   DB 오류로 이전 앱이 복구되면 해당 업데이트의 재시도는 24시간 유예됩니다.

Mac에서 서명 검사와 실제 패키지의 시험 실행은 릴리스 빌드 후 다음 명령으로 확인합니다.

```sh
(cd .desktop-build/darwin-arm64 && GO111MODULE=off TEST_TARGET=darwin-arm64 go test -count=1 -v .)
```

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
