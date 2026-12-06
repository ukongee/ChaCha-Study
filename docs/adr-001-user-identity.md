# ADR-001: 유저 식별 구조 설계 변천사

## 배경

ChaCha Study는 로그인 없이 CNU AI API 키만 입력하면 쓸 수 있는 BYOK(Bring Your Own Key) 구조다.
인증 서버 없이 "같은 사람"을 어떻게 식별할 것인가가 핵심 설계 문제였다.

---

## Phase 1 — Supabase Auth (001_initial.sql)

### 구조
```sql
documents (
  user_id uuid references auth.users NOT NULL,
  ...
)
```
Supabase 이메일 로그인으로 유저를 구분. RLS 정책으로 `auth.uid() = user_id` 검사.

### 문제
- 강의자료 AI 도구에 회원가입/로그인은 오버엔지니어링
- BYOK 구조와 충돌: 이미 API 키가 있는 사람에게 별도 계정을 요구하는 것은 불필요한 마찰

### 결정
Auth 레이어 전체 제거.

---

## Phase 2 — 인증 없음, UUID = 접근 토큰 (002_byok_refactor.sql)

### 구조
```sql
-- documents에서 user_id 컬럼 제거
-- document UUID 자체가 접근 토큰
ALTER TABLE documents DROP COLUMN user_id;
```

### 의도
문서 UUID를 아는 사람만 접근 가능. 공유하려면 UUID를 전달하면 됨.

### 문제
- 유저 식별 자체가 불가능 → "내 문서 목록"을 보여줄 수 없음
- 브라우저 localStorage 초기화 시 모든 문서 접근 불가

---

## Phase 3 — API 키 해시로 유저 구분 (004_api_key_hash.sql)

### 구조
```sql
ALTER TABLE documents ADD COLUMN api_key_hash text;
CREATE INDEX documents_api_key_hash_idx ON documents (api_key_hash);
```

클라이언트에서 API 키를 SHA-256 해시한 값을 문서에 저장.
같은 API 키 → 같은 해시 → 같은 유저로 인식.

### 문제 발견 (핵심 트러블슈팅)
> **API 키를 변경하면 해시값이 바뀌어 기존 문서가 모두 사라진다.**

`api_key_hash`는 credential(인증 수단)을 identity(식별자)로 쓰는 구조적 결함.
키 교체 = 새로운 사람이 되는 문제.

---

## Phase 4 — device_id 시도 (005_device_id.sql)

### 구조
```sql
ALTER TABLE documents ADD COLUMN device_id text;
```

클라이언트에서 UUID를 생성해 localStorage에 저장, API 키와 독립적으로 유저 식별.

### 문제
- 기기/브라우저가 달라지면 다른 사람으로 인식
- 여러 기기에서 같은 문서에 접근 불가
- api_key_hash와 device_id 두 컬럼이 공존하며 정합성 문제 발생

---

## Phase 5 — users 테이블 + 데이터 마이그레이션 (006_user_id.sql)

### 구조
```sql
CREATE TABLE users (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE user_api_keys (
  key_hash   text PRIMARY KEY,          -- API 키의 해시
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE
);

ALTER TABLE documents ADD COLUMN user_id uuid REFERENCES users(id);
```

**credential과 identity를 분리**: API 키(credential)와 user_id(identity)를 별도 테이블로 관리.
한 유저가 여러 API 키를 가질 수 있는 구조(`user_api_keys`).

### 기존 데이터 마이그레이션
api_key_hash 기반으로 쌓인 기존 문서들을 데이터 손실 없이 새 구조로 이전:

```sql
DO $$
DECLARE
  r           RECORD;
  new_user_id uuid;
BEGIN
  FOR r IN
    SELECT DISTINCT api_key_hash
    FROM documents
    WHERE api_key_hash IS NOT NULL AND user_id IS NULL
  LOOP
    -- 각 고유 api_key_hash마다 새 user 생성
    INSERT INTO users (id) VALUES (gen_random_uuid()) RETURNING id INTO new_user_id;

    -- api_key_hash → user_id 매핑 등록
    INSERT INTO user_api_keys (key_hash, user_id)
    VALUES (r.api_key_hash, new_user_id)
    ON CONFLICT (key_hash) DO NOTHING;

    -- 해당 해시로 생성된 기존 문서 전부 이전
    UPDATE documents
    SET user_id = new_user_id
    WHERE api_key_hash = r.api_key_hash AND user_id IS NULL;
  END LOOP;
END $$;
```

### 해결된 것
- API 키가 바뀌어도 같은 user_id 유지 → 기존 문서 보존
- `user_api_keys`에 새 키 추가만 하면 됨

---

## Phase 6 — 서버 발급 세션 토큰 (007_user_sessions.sql)

### 구조
```sql
CREATE TABLE user_sessions (
  token        text PRIMARY KEY DEFAULT encode(gen_random_bytes(32), 'hex'),
  user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_used_at timestamptz NOT NULL DEFAULT now()
);
```

클라이언트는 user_id를 직접 전송하지 않는다.
서버가 요청마다 `api_key → user_api_keys → user_id`로 내부 resolve.

### 보안 개선
- 클라이언트가 user_id를 모르므로 타인의 문서 UUID를 추측해도 user_id 위조 불가
- 세션 토큰은 서버에서만 발급, 만료 관리 가능

---

## Phase 7 — device_id를 identity 앵커로 (012_device_identity.sql)

### 운영 중 발견한 문제
Phase 5~6 구조에서 identity는 결국 **API 키 해시**로 찾아졌다.
학생이 CNU AI 키를 **재발급**하면 새 해시 → 새 user_id → **기존 문서가 전부 사라진 것처럼** 보였다.
"키가 바뀌어도 사람은 바뀌지 않는다"는 원칙을 세워 놓고, 키 재발급이라는 가장 흔한 경우를 놓친 것이다.

### 구조
```sql
CREATE TABLE user_devices (
  device_id  text PRIMARY KEY,          -- 브라우저 localStorage의 랜덤 UUID
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE
);
```

`resolveUser` 해석 순서:
1. `x-device-id`가 `user_devices`에 있으면 → 그 user (키가 바뀌어도 동일 인물)
2. 없으면 API 키 해시로 → `user_api_keys` → (레거시) `documents.api_key_hash` → 신규 user 생성
3. 해석된 user에 현재 기기를 바인딩, 키도 연결 (first-write-wins, 기존 매핑 덮어쓰지 않음)

### Phase 4(device_id)와 무엇이 다른가
Phase 4는 device_id를 **문서 컬럼**으로 두고 api_key_hash와 경쟁시켜 정합성이 깨졌다.
Phase 7은 device_id를 **users에 대한 매핑 테이블**로 둔다.
- 한 user가 여러 기기를 가질 수 있다 (새 기기는 같은 키로 들어오면 2번 경로로 같은 user에 바인딩)
- 같은 기기에서 키를 바꾸면 1번 경로로 같은 user — 문서 유지
- 클라이언트는 여전히 user_id를 보내지 않는다. device_id는 추측 불가능한 UUID로, 그 기기의 데이터에만 접근한다.
- `user_devices` 테이블이 없으면(마이그레이션 전) 조용히 키 해시 경로로 동작한다 — 배포 순서에 안전.

---

## 최종 구조 요약

```
device_id (기기 앵커, localStorage UUID) ──┐
                                           ├─→ users.id (identity, 영구 불변) ─→ documents.user_id
API 키 (credential) ─ SHA-256 ─ user_api_keys ┘
```
device_id 매핑이 우선하고, 처음 보는 기기는 API 키로 찾은 뒤 기기를 바인딩한다.

---

## 설계에서 얻은 교훈

| 시도 | 실패 원인 |
|------|-----------|
| auth.users | BYOK와 구조적 충돌 |
| api_key_hash = identity | credential ≠ identity |
| device_id | 기기 종속성, 멀티 디바이스 불가 |
| users + user_api_keys | credential과 identity 분리 — 하지만 키 재발급 시 여전히 새 user |
| users + user_devices | **기기 매핑을 identity 앵커로** → 키 재발급에도 유지 |

**핵심 원칙**: 인증 수단(credential)과 식별자(identity)는 분리해야 한다.
키가 바뀌어도 사람은 바뀌지 않는다.
