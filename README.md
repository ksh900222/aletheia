# Aletheia · Project Planner

각자 자기 PC에 업무를 기록하고, 프로젝트별로 선택한 일정만 연결해 함께 보는 플래너입니다.
Node.js, Express, SQLite와 Vanilla JS를 사용합니다.

서버 PC에서 **프로젝트 분석**을 열어 영업일 계획, 프로젝트 이력, 보고서와 관리 도구를 사용할 수 있습니다.
[업무 분석과 운영 안내](WORKSPACE.md)에 계정과 복원, Windows 설치, 로컬 모델과 외부 연동 설정을 정리했습니다.

## 앱 파일 하나로 시작하기

[최신 정식 버전과 기존 Git 설치용 업데이트 파일 다운로드](https://github.com/ksh900222/aletheia/releases/latest)

배포 파일에는 Node.js와 SQLite가 들어 있습니다. 사용하는 컴퓨터에 맞는 파일 하나만 열면 됩니다.

| 컴퓨터 | 처음 사용 | 이후 실행 |
| --- | --- | --- |
| Windows x64 | [Aletheia-Windows-x64.exe](https://github.com/ksh900222/aletheia/releases/latest/download/Aletheia-Windows-x64.exe) 더블클릭 | 같은 파일 더블클릭 |
| Ubuntu 데스크톱 amd64 | [Aletheia-Ubuntu-amd64.deb](https://github.com/ksh900222/aletheia/releases/latest/download/Aletheia-Ubuntu-amd64.deb) 열기 → 설치 | 앱 메뉴에서 **Aletheia** 선택 |
| Mac Apple Silicon | [ZIP 다운로드](https://github.com/ksh900222/aletheia/releases/latest/download/Aletheia-macOS-arm64.zip) → 압축을 풀고 `Aletheia.app` 열기 | 같은 앱 열기 |

기본 브라우저가 열립니다. 탭을 닫은 뒤 다시 실행하면 기존 서버에 연결합니다. 완전히 마치려면 상단의 **앱 종료**를 누릅니다.
데스크톱 앱은 개인용으로 이 PC에서만 접속됩니다. 기존 소스 설치와는 별도의 데이터 폴더를 사용합니다.
[데이터 위치와 이전 방법](WORKSPACE.md#데스크톱-앱)을 확인하세요.

0.2.2부터 앱을 실행하면 GitHub의 최신 정식 릴리스를 확인합니다. 더 새 버전의 서명과 파일을 검증하고 설치합니다.
연결이 안 되면 설치된 버전이 열립니다. **프로젝트 분석 → 관리·복원 → 앱 자동 업데이트**에서 끌 수 있습니다.
이전 앱은 먼저 종료하고 0.2.2 이상으로 한 번 교체해야 합니다.

배포 파일은 빌드한 컴퓨터의 `dist/`에 생기며 Git에는 포함되지 않습니다.
[배포 파일 만들기](tools/desktop/README.md)와 아래 소스 실행 방법은 개발자용입니다.

## 각자 관리하고 함께 보기

1. 양쪽에서 **연결 관리**를 엽니다. 한 사람이 일회용 코드를 발급하고 상대는 내 이름과 받은 코드를 입력해 연결을 요청합니다.
2. 두 화면에서 확인 번호를 대조한 뒤 발급자가 승인합니다. 이 한 번으로 두 기기가 연결되며 아직 업무는 공개되지 않습니다.
3. **프로젝트**에서 각자 비공개 업무와 공유 대상을 선택해 저장합니다. **공유 설정**에서 기기를 지정해 공유를 시작하거나 상대가 공개한 프로젝트를 받아 보세요.
4. 왼쪽 **홈 표시 범위**에서 프로젝트를 고르면 공동작업, 간트, 리포트, 스프린트 리뷰와 카테고리가 함께 바뀝니다. **전체 보기**로 돌아갈 수 있습니다.
5. 팀원 업무를 내 후속 업무에 연결합니다. 변경안은 내가 검토해 수락해야 내 일정에 반영됩니다.

두 기기 모두 신뢰하는 사설망에서 TCP 3177 통신이 가능해야 합니다. 개인 플래너의 3000 포트를 열 필요가 없습니다.
[공유 범위, 중지 방법, 기존 팀 모드](WORKSPACE.md#프로젝트-연결)를 참고하세요.

## 기존 설치를 업데이트할 때

### Git으로 설치한 0.1.0에서 처음 업데이트

1. 기존 서버를 종료합니다. 공식 저장소의 `main`과 최신 릴리스에 새 버전이 공개된 후 사용하세요.
2. 운영체제에 맞는 파일 하나를 기존 설치 폴더의 `package.json` 옆에 놓고 실행합니다.
   Windows는 `Update-Aletheia.cmd`, macOS는 `Update-Aletheia.command`, Ubuntu는 `Update-Aletheia.sh`입니다.
   macOS와 Ubuntu에서 실행 권한이 없다면 터미널에서 `sh Update-Aletheia.command` 또는 `sh Update-Aletheia.sh`로 실행하세요.
3. Git, Node.js 22와 npm이 필요합니다. 도구가 새 코드를 별도 폴더에서 설치하고 테스트합니다.
   Git이 기존 파일을 변경하기 전에 설치 폴더 옆 `Aletheia-backup-*`에 `data/`, `uploads/`, `backup/`을 복사해 검증합니다.
   이후 코드와 의존성을 교체하고 기존 DB를 변환합니다. 성공하면 서버와 브라우저가 열립니다.
   창을 닫으면 서버가 종료될 수 있습니다. 다음 실행부터는 `npm start` 또는 Windows의 `start-windows.cmd`로도 업데이트를 확인합니다.

수동으로 먼저 `git pull`하면 Git에서 관리하던 팀원 CSV와 옛 백업이 삭제될 수 있습니다.
서버가 실행 중이거나 별도 데이터 경로를 쓰거나 작업 폴더에 변경이 있으면 첫 업데이트를 진행하지 마세요.
개인 파일을 지우거나 Git 변경을 강제로 초기화하지 마세요. 데스크톱 앱으로 옮기려면
[기존 데이터 이전 방법](WORKSPACE.md#데스크톱-앱)을 참고하세요.

### 공유 설정 확인

1. 기본 접속은 내 PC로 제한됩니다. 기존 원격 편집 계정은 댓글만 가능하며 `WRITE_ALLOWLIST`는 사용하지 않습니다.
   0.2.0부터 기존 AL1 코드는 사용이 중지됩니다. 백업 복원 시에도 기기 연결과 공유 권한을 다시 설정하세요.
2. 새 프로젝트 연결은 기존 팀 목록을 자동으로 가져오지 않습니다. 기존 전체 팀 공유는 소스 실행 시
   `ALETHEIA_LEGACY_TEAM=1`과 LAN 바인딩을 명시한 경우에만 열립니다. 이 경우 기존 공유 경로는
   프로젝트별 체크박스와 별개로 전체 일정과 공개 리포트를 제공하므로 신뢰하는 환경에서만 사용하세요.
   Node 실행 시 .env를 자동으로 읽지 않습니다. 로컬 프록시로 다른 사용자의 요청을 전달하지 마세요.
3. 모든 팀원을 업데이트하세요. 공유 제외 및 삭제된 리포트는 다음 정상 동기화 시
   상대방이 만든 그룹의 원본 목록에서도 제거됩니다. 오프라인 복사본, 내려받은 파일,
   과거 아카이브와 Git 이력은 자동으로 회수되지 않습니다.

### 0.2.1부터 적용되는 보호 기능

- 기존 DB를 다른 앱 버전에서 열 때 먼저 통합 백업을 생성하고 검사합니다. **프로젝트 분석 → 관리·복원**의
  통합 백업 목록에서 버전과 시각을 확인할 수 있습니다. 같은 버전 재시작과 빈 DB 생성은 제외합니다.
- 프로젝트에 속하지 않았던 내 업무만 최초 한 번 **기본 개인 프로젝트**에 비공개로 배정합니다.
  동명의 프로젝트가 있으면 새 이름에 번호를 붙입니다. 기존 프로젝트의 공유 범위는 유지됩니다.
  일정에 연결되지 않은 과거 리포트도 DB에 남습니다. 실험용 스프린트 형식은 삭제하지 않고 변환을 중단합니다.
- DB 변환은 한 트랜잭션에서 수행합니다. 기존 테이블 건수와 SQLite 무결성, 외래 키를 확인하고 실패하면 취소합니다.
  구형 AL1 권한은 폐기합니다. 외부 경로에 연결한 문서, 별도 환경변수로 지정한 팀 파일과 기기 개인 키는
  통합 백업에 포함되지 않습니다. 외부 저장소에도 별도 사본을 보관하세요.
- 소스 자동 업데이트는 [실행 설정](WORKSPACE.md#소스-설치와-실행)에서 끌 수 있습니다. 새 버전의 DB 검증이 실패하면
  업데이트 도구가 적용한 코드와 의존성도 복구합니다. 사용자가 파일을 변경하거나 프로세스를 강제 종료한 경우
  자동 복구가 제한됩니다. 배포용 앱은 [이전 버전 실행 조건](WORKSPACE.md#데스크톱-앱)을 참고하세요.

## 검증과 동작 원칙

`npm ci` 후 `npm test`로 메모리 DB, 로컬 HTTP 및 모의 팀 동기화 테스트를 실행합니다.
테스트 전용 ALETHEIA_TEST_MEMORY=1은 일반 서버 실행 시 사용하지 마세요.

- Strong 관계는 선택한 시작일·종료일 제약과 대기일을 검사합니다. 자동 조정은 연결된 일정 전체를 재검증하고
  warn_only 관계는 최종 충돌만 표시합니다. 계산이 수렴하지 않으면 변경을 취소합니다.
- planned는 사용자 계획, actual은 의존성을 반영한 계산값입니다. 실적 기록과는 구분하세요.
- 공유 테이블 변경 시 SQLite 트리거가 버전을 올립니다. 상대방의 그룹 캐시를 복제할 때는
  버전을 올리지 않습니다. 복제가 성공해야 새 버전을 확정합니다.

## 일정 변경 미리보기와 병목 분석

**기존 일정의 계획일**을 편집하거나 간트 막대를 이동·늘리면 저장 전에 변경 전후의 예상일을 비교합니다.
Shift로 여러 막대를 옮길 때는 표시된 직속 강한 연결까지 한 번에 적용합니다.
기준일과 실제 수행일은 자동으로 옮기지 않습니다. 취소하거나 Esc를 누르면 변경은 저장되지 않습니다.
미리보기 후 동기화 버전이 바뀌면 저장을 중단합니다. 최신 데이터를 불러와 다시 검토하세요.

- 직접 영향은 편집한 일정 바로 다음 단계, 간접 영향은 두 단계 이상 떨어진 후속 일정입니다.
  실제 예상일이 변한 일정만 세며 중복 경로에서는 가장 짧은 거리를 씁니다.
  역방향으로 조정된 선행 일정과 기타 연결은 별도로 표시합니다.
- 전체 종료일은 내 모든 일정 중 가장 늦은 예상 종료일입니다. 현재 화면의 필터와 무관하며
  팀원·가져온 아카이브 일정은 제외합니다. 날짜 차이는 달력일 기준입니다.
- 간트 이동과 크기 변경은 Ctrl/Cmd+Z로 실행 취소할 수 있습니다. 편집창에서는 변경 이력을 이용하세요.
  신규 등록, 의존성 자체의 편집, 업무 요청에서의 저장에는 미리보기 창이 나오지 않습니다.

### 강한 의존성

의존성 추가·편집 창에서 연결 기준과 추가 대기일(0~3650일)을 고릅니다.
선행·현재·후행을 한 번에 연결하면 두 관계에 같은 설정을 적용합니다.
기존 연결 및 구버전 ZIP에는 SS와 대기 0일을 적용합니다.

| 기준 | 대기 0일일 때 | 선행 일정이 5월 1~3일이고 대기가 1일일 때 |
|---|---|---|
| SS | 선행 시작일 당일부터 시작 가능 | 5월 2일부터 시작 |
| FS | 선행 종료 다음 날부터 시작 가능 | 5월 5일부터 시작 |
| FF | 선행 종료일 당일부터 종료 가능 | 5월 4일부터 종료 |

자동 조정은 기간을 유지합니다. 연결을 수정할 때는 선행에서 후행으로 계산합니다.
후행 일정 자체를 앞당겨 편집하면 선행도 앞당길 수 있습니다. 함께 선택한 선행 일정은 역방향 조정에서 보호합니다.
경고 전용 관계는 일정을 움직이지 않으며 충돌로 표시합니다.

### 병목 분석

도구 모음의 **병목 분석**에서 내 전체 미완료 일정의 후속 업무와 충돌을 확인합니다.
직접·간접 수에는 경고 전용을 포함한 강한 연결을 사용합니다.
막대와 순위는 현재 예상일에 여유가 없는 자동 조정 경로를 따라 도달하는 미완료 일정 수를 나타냅니다.
그룹 경계가 있는 기존 카테고리 연결은 이 순위 계산에서 제외합니다.
완료된 일정은 경로 중간을 지날 수 있지만 개수에는 포함하지 않습니다.
순위는 하루 지연에 대한 민감도 지표이며 인력·공휴일·프로젝트 마감일을 고려한 예측은 제공하지 않습니다.

### API

- `POST /api/schedules/preview`에 `moves` 배열을 보냅니다. 각 항목은 `id`, `planned_start`, `planned_end`와
  선택적인 `history_version`입니다. 계산과 이력 기록은 반환 전에 롤백됩니다.
- `POST /api/schedules/apply`에 같은 배열과 응답의 `version`을 보냅니다. 버전이 다르면 409를 반환합니다.
  단일 편집창의 PUT은 `preview_version`으로 같은 검사를 합니다.
- `GET /api/schedules/analysis/bottlenecks`로 병목 순위와 충돌 목록을 조회합니다.

## 일정 비교와 변경 이력

스케줄 편집창에서 계획을 변경하고 실제 시작일과 완료일을 기록합니다.
새 일정은 생성할 때의 계획을 기준으로 삼습니다. 기존 일정은 업그레이드 시점의 계획을
‘도입 시 계획’으로 표시합니다. 과거 이력을 추정하거나 완료 상태로 날짜를 채우지 않습니다.

| 구분 | API 필드 | 의미 |
|---|---|---|
| 기준 | `baseline_start/end` | 등록 또는 기능 도입 시점에 고정 |
| 계획 | `planned_start/end` | 사용자가 편집하는 현재 계획 |
| 예상 | `forecast_start/end` | 의존성 계산 결과. 이전 API의 `actual_start/end`와 동일 |
| 실적 | `performed_start/end` | 실제 수행일. 시작만 기록 가능하며 null로 지울 수 있음 |

완료일을 입력하면 기준 종료일과의 차이를 달력 일수로 표시합니다. 완료일이 비어 있으면
가장 최근에 저장한 예상 종료일을 비교합니다. 상태와 실제 수행일은 독립적입니다.

- 변경 이력에서 **변경 전 값 불러오기**를 누르면 해당 기록에서 바뀐 편집 가능 항목만
  입력란에 채워집니다. 저장하면 새 이력이 생기고, 취소하면 원래 값이 유지됩니다.
  자동 조정된 예상일과 카테고리 이동은 이 버튼으로 복원하지 않습니다.
- `GET /api/schedules/:id/history`는 최신순으로 20건을 반환합니다. 다음 페이지는
  `?before=<next>`를 사용합니다. 편집창은 저장 시 `history_version`을 보내며,
  그 사이 변경된 일정에는 409를 반환합니다. 이전 클라이언트는 이 값을 생략할 수 있습니다.
- 기준일·실적·이력은 서버 PC에서만 조회합니다. 팀 스냅샷과 전달용 ZIP에서 제외되므로
  이전 시에는 planner.db를 백업하세요. 일정이나 상위 카테고리를 삭제하면 해당 기록도 삭제됩니다.
- 일정 변경 코드는 `db.scheduleTransaction(source, work)`로 묶습니다. 중첩된 계산 중간 단계는
  기록하지 않으며 같은 작업에서 바뀐 일정마다 변경 전후 차이 한 건만 저장합니다.
  앱 외부에서 DB를 직접 수정한 내용은 이력으로 추적하지 않습니다.

## 요구사항

- **Node.js 20 이상** (LTS 22 권장).
- 그 외 별도 빌드 도구 없음. `better-sqlite3` 가 prebuilt 바이너리 제공.

## 소스에서 처음 실행

```bash
npm install
npm start
```

브라우저에서 http://localhost:3000

## 환경변수

| 변수 | 기본 | 설명 |
|---|---|---|
| `PORT` | `3000` | 서버 포트 |
| `HOST` | `127.0.0.1` | 개인 플래너 접속 주소 |
| `ALETHEIA_LEGACY_TEAM` | 끔 | 1이면 소스 실행 시 기존 팀 서버의 공유 허용 |

예:

```bash
# 다른 포트로
PORT=4000 npm start

# 기존 팀 모드 전용. 팀 토큰을 가진 사람에게 전체 일정이 공개됩니다.
ALETHEIA_LEGACY_TEAM=1 HOST=0.0.0.0 npm start

# Windows PowerShell
$env:PORT="4000"; npm start
```

## 데이터 위치

| 경로 | 내용 |
|---|---|
| `data/planner.db` | SQLite 메인 DB (categories, schedules, dependencies, reports, attachments, collab_links) |
| `data/holidays.json` | 한국 공휴일 캐시 — 서버 시작 시/24h 마다 외부 API 에서 자동 갱신 |
| `uploads/` | 첨부 파일 (사용자 업로드) |

팀 설정과 팀원 목록까지 보존하려면 data/ 전체와 uploads/를 백업하세요.

## 다른 PC 로 옮기기

### Git 사용 (권장)
```bash
# 현재 PC: 코드만 push (data/, uploads/ 는 .gitignore 로 제외됨)
git push <remote>

# 새 PC
git clone <remote>
npm install
# data/, uploads/ 는 USB/네트워크로 별도 복사
npm start
```

### 압축 복사
```bash
# 현재 PC — node_modules 와 SQLite WAL 임시 파일 제외하고 압축
tar --exclude='node_modules' --exclude='*.db-shm' --exclude='*.db-wal' \
    --exclude='.DS_Store' \
    -czf project_planner.tar.gz project_planner/

# 새 PC
tar -xzf project_planner.tar.gz
cd project_planner
npm install
npm start
```

### 새 PC 사전 준비

**Ubuntu 24 LTS**:
```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
```

**Windows**: [nodejs.org](https://nodejs.org/) 에서 LTS 설치 프로그램 다운로드 → 실행. "Tools for Native Modules" 체크박스는 보통 안 켜도 됨 (better-sqlite3 prebuilt 가 있음). `npm install` 시 빌드 에러가 나면 그때 켜고 재설치.

> 사내/기관 네트워크 환경(회사 보안 인증서가 끼는 환경) 이라면 아래 「Windows 사내망 설치」 절차를 따르세요.

### Windows 사내망 설치 (시스템 인증서 환경)

사내망에서는 외부 HTTPS 가 회사 보안 인증서 체인을 거치는 경우가 많아, Node 의 번들 CA 만으로 `npm install` 시 인증서 오류가 날 수 있습니다. 또한 **Node 24 는 사내망 호환성 이슈가 보고**되어 **Node 22 LTS (22.22.2 권장)** 사용을 권장합니다.

**1) Node.js 22.22.2 설치** — MSI 직접 다운로드:
[https://nodejs.org/dist/v22.22.2/node-v22.22.2-x64.msi](https://nodejs.org/dist/v22.22.2/node-v22.22.2-x64.msi)

또는 PowerShell 자동 설치:
```powershell
$msi = "$env:USERPROFILE\Downloads\node-v22.22.2-x64.msi"
Invoke-WebRequest -Uri "https://nodejs.org/dist/v22.22.2/node-v22.22.2-x64.msi" -OutFile $msi
Start-Process msiexec.exe -ArgumentList '/i', $msi, '/qn', '/norestart' -Wait
```

**2) Node 가 Windows 시스템 인증서 저장소를 쓰도록 설정** — 사용자 환경변수 1회 등록 (이후 모든 새 셸에 적용):
```powershell
[Environment]::SetEnvironmentVariable('NODE_OPTIONS','--use-system-ca','User')

# 현재 열려있는 셸에도 즉시 적용
$env:NODE_OPTIONS='--use-system-ca'
```

**3) 의존성 설치 + 실행**
```powershell
cd E:\KSH_DxCode\aletheia    # 프로젝트 경로 (예시)
npm install
npm start
```
브라우저에서 [http://localhost:3000](http://localhost:3000)

**점검 명령**
```powershell
node -v                     # v22.22.2 기대
npm -v                      # 10.9.7 이상 기대
npm view express version    # npm 레지스트리 접속 확인
```

## 옮길 때 가져가지 말 것

- `node_modules/` — OS/CPU 별 native 바이너리. 새 PC 에서 `npm install` 로 재생성.
- `data/planner.db-shm`, `data/planner.db-wal` — SQLite WAL 임시. 서버 정상 종료 후 사라지거나, 옮겨도 SQLite 가 알아서 복구.
- `.DS_Store` — macOS 시스템 파일.

## 백업

서버 종료 후 `data/planner.db` 와 `uploads/` 를 통째로 복사하면 됩니다. WAL 모드라 실행 중에도 복사 가능하지만, `.db-shm` / `.db-wal` 까지 같이 복사하지 않으면 일부 최근 변경이 누락될 수 있습니다.

```bash
# 안전한 백업 (서버 정지 후)
tar -czf backup-$(date +%Y%m%d).tar.gz data/planner.db uploads/
```

## 개발 모드

파일 변경 시 자동 재시작:
```bash
npm run dev
```

(Node 의 `--watch` 사용. 별도 nodemon 패키지 불필요.)

## 주요 단축키 / 조작

- 간트 막대 **드래그** — 일정 이동.
- 간트 막대 **Cmd/Ctrl + 클릭** — 강한 의존 생성 (두 막대 차례로).
- 간트 막대 **Opt/Alt + 클릭** — 약한 의존 생성.
- 간트 막대 **Shift + 드래그** — 그룹 이동 (화면에 보이는 내 직속 strong 선행·후행 일정 포함).
- 간트 헤더의 **날짜 셀 클릭** — 그 날짜에 걸리는 막대만 강조 (sticky 모드). 막대 클릭 시 일일 리포트 모달.
- **ESC** — sticky 모드 / 의존 생성 모드 해제.
- **Cmd/Ctrl + Z** — 실행 취소 (드래그 / 상태 변경 / 의존 생성 등).
- **Cmd/Ctrl + Shift + Z** 또는 **Cmd/Ctrl + Y** — 다시 실행.

## 공동작업 (공유 링크 모음)

사이드바의 **공동작업** 버튼 — Teams 채팅 등에서 공유된 링크를 제목·설명·관련 카테고리·태그와 함께 기록.

- **+ 링크 추가** 로 등록 (URL 필수, http/https 만 허용. `teams.microsoft.com/...` 처럼 스킴 없이 붙여 넣으면 `https://` 자동 보정).
- 제목 클릭 시 새 탭으로 열림. **편집** / **숨기기**(목록에서만 감춤) / **삭제**(확인 후 영구 삭제).
- **숨긴 항목 보기** 체크 시 숨긴 링크가 함께 보이고 **숨김 해제** 가능. 검색창은 제목·설명·링크·태그·카테고리 대상.
- 데이터는 `data/planner.db` 의 `collab_links` 테이블에 저장. 본인 PC 전용 — 팀원 동기화·데이터 보관 ZIP 에는 포함되지 않고, API(`/api/collab-links`)는 쓰기 허용 IP 에서만 접근 가능.

## 변경 이력

상세 변경 내역은 [`md/PROJECT_LOG.md`](md/PROJECT_LOG.md) 참고.
