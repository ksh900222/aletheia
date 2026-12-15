# Aletheia · Project Planner

개인 SQLite에 일정을 기록하고 팀원 간에 리포트와 스프린트 그룹을 동기화하는 웹앱입니다.
Node.js, Express, SQLite와 Vanilla JS를 사용합니다.

## 기존 설치를 업데이트할 때

1. 서버를 종료하고 `data/`, `uploads/`, 기존 `backup/`을 저장소 밖에 복사합니다.
   이전에 추적되던 백업과 `data/team_peers.csv`는 버전 관리에서 제외했으므로 업데이트 도중 사라질 수 있습니다.
   팀 설정과 팀원 DB도 보관하세요. 자동 백업은 planner.db만 포함합니다.
   구형 DB에 reports_schedule_link_v1 이력이 없다면 최초 실행 시 기존 리포트를 초기화하는
   이전 정책이 적용됩니다. 리포트가 있으면 data/planner.db.backup-* 사본을 검증하고,
   백업이나 검증이 실패하면 변환을 중단합니다.
2. 기존 코드에 내장했던 IP 예외를 제거했습니다. 추가 권한은 실행 환경에 쉼표로 구분한 IP 목록을 지정합니다.
   `WRITE_ALLOWLIST`는 관리 및 쓰기, `COMMENT_ALLOWLIST`는 댓글과 다운로드,
   `READ_ALLOWLIST`는 다운로드를 허용합니다. 등록된 팀원도 다운로드할 수 있습니다.
   Node 실행 시 .env를 자동으로 읽지 않습니다.
3. 개인용은 `HOST=127.0.0.1 npm start`로 실행합니다. 기본값은 LAN 공유이며 일반 일정과
   공개 리포트는 서버에 접속 가능한 사용자에게 보입니다. 소유자는 서버 PC의 IP로 판별하므로
   로컬 프록시로 요청을 전달하지 마세요. 팀 통신은 신뢰할 수 있는 내부망에서만 사용하세요.
4. 모든 팀원을 업데이트하세요. 공유 제외 및 삭제된 리포트는 다음 정상 동기화 시
   상대방이 만든 그룹의 원본 목록에서도 제거됩니다. 오프라인 복사본, 내려받은 파일,
   과거 아카이브와 Git 이력은 자동으로 회수되지 않습니다.

## 검증과 동작 원칙

`npm ci` 후 `npm test`로 메모리 DB, 로컬 HTTP 및 모의 팀 동기화 테스트를 실행합니다.
테스트 전용 ALETHEIA_TEST_MEMORY=1은 일반 서버 실행 시 사용하지 마세요.

- Strong 관계는 시작일 순서를 검사합니다. 자동 조정은 연결된 일정 전체를 재검증하고
  warn_only 관계는 최종 충돌만 표시합니다. 계산이 수렴하지 않으면 변경을 취소합니다.
- planned는 사용자 계획, actual은 의존성을 반영한 계산값입니다. 실적 기록과는 구분하세요.
- 공유 테이블 변경 시 SQLite 트리거가 버전을 올립니다. 상대방의 그룹 캐시를 복제할 때는
  버전을 올리지 않습니다. 복제가 성공해야 새 버전을 확정합니다.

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

## 처음 실행

```bash
npm install
npm start
```

브라우저에서 http://localhost:3000

## 환경변수

| 변수 | 기본 | 설명 |
|---|---|---|
| `PORT` | `3000` | 서버 포트 |
| `HOST` | `0.0.0.0` | 바인딩 주소. 기본값으로 같은 네트워크의 다른 기기에서도 접속 가능 |

예:

```bash
# 다른 포트로
PORT=4000 npm start

# LAN 의 다른 기기에서도 접속 (방화벽 허용 필요)
HOST=0.0.0.0 npm start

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
- 간트 막대 **Shift + 드래그** — 그룹 이동 (직속 strong 선행도 함께).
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
