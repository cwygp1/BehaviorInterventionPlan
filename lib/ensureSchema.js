import { sql as rawSql } from '@vercel/postgres';

// Cached promise — runs once per cold start. If migration fails,
// the cache is cleared so the next request can retry.
let migrationPromise = null;

export function ensureSchema() {
  if (!migrationPromise) {
    migrationPromise = runMigrations().catch((err) => {
      migrationPromise = null;
      throw err;
    });
  }
  return migrationPromise;
}

async function runMigrations() {
  // Users (auth) + terms-of-service consent metadata (policy v1.0)
  await rawSql`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      name VARCHAR(100) NOT NULL,
      school VARCHAR(200) DEFAULT '',
      terms_version VARCHAR(20) DEFAULT '',
      terms_agreed_at TIMESTAMP NULL,
      user_agent VARCHAR(300) DEFAULT '',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;
  await rawSql`ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_version VARCHAR(20) DEFAULT ''`;
  await rawSql`ALTER TABLE users ADD COLUMN IF NOT EXISTS terms_agreed_at TIMESTAMP NULL`;
  await rawSql`ALTER TABLE users ADD COLUMN IF NOT EXISTS user_agent VARCHAR(300) DEFAULT ''`;

  // 선생님별 사용 지원 단계(Tier) — 메뉴 스코핑용. '1,2,3' CSV, ''=미설정(전체 표시).
  await ensureUserTierCol();

  // 사용자 역할(role) — 관리자 페이지·Q&A 게시판 답변 권한용.
  await ensureUserRoleCol();
  await ensureUserDemoCol(); // 1009(mds/48 #21): 체험 계정 열도 본 마이그레이션에 묶는다
  await ensureUserUiModeCol(); // 1101(mds/54 §4): 화면 모양(새 디자인/기존 디자인) 선택
  await ensureUserTokenVersionCol(); // 1104(mds/58 auth-24): 로그아웃한 세션 토큰 무효화

  // Q&A 게시판 (사람 관리자가 답변) — mds/28 Part B.
  await ensureQaSchema();

  // AI 전문가 채팅 스레드(대화방) — mds/28 Part C.
  await ensureChatThreads();

  await rawSql`
    CREATE TABLE IF NOT EXISTS students (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      student_code VARCHAR(100) NOT NULL,
      level VARCHAR(50) DEFAULT '',
      disability VARCHAR(100) DEFAULT '',
      note TEXT DEFAULT '',
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(user_id, student_code)
    )
  `;

  // 강점/어려움 분리 저장 — note(비식별 요약)와 별개로 구조화해 보관한다.
  // 출발점 분석에서 강점→'학생 강점', 어려움→'행동특성(교사관찰)'로 각각 연동.
  await ensureStudentProfileCols();

  // Classes (학급) — the new middle layer in the hierarchy:
  //   선생님(user) → 년도(school_year) → 학급(class) → 학생(student).
  // A class belongs to a teacher and a school year; students belong to a class.
  // user_id is kept denormalized on students (below) so ownership checks and
  // per-student APIs continue to work without an extra JOIN.
  await rawSql`
    CREATE TABLE IF NOT EXISTS classes (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      school_year INTEGER NOT NULL,
      name VARCHAR(50) NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(user_id, school_year, name)
    )
  `;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_classes_user_year ON classes(user_id, school_year)`;

  // Link students to a class. Nullable during migration; backfilled below.
  await rawSql`ALTER TABLE students ADD COLUMN IF NOT EXISTS class_id INTEGER REFERENCES classes(id) ON DELETE CASCADE`;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_id)`;

  // --- Backfill: every existing user gets a default 2026 / "1반" class, and
  // any student without a class is assigned to that user's default class.
  // Idempotent: ON CONFLICT DO NOTHING + only touches NULL class_id rows.
  await rawSql`
    INSERT INTO classes (user_id, school_year, name)
    SELECT DISTINCT s.user_id, 2026, '1반'
    FROM students s
    WHERE s.class_id IS NULL AND s.user_id IS NOT NULL
    ON CONFLICT (user_id, school_year, name) DO NOTHING
  `;
  await rawSql`
    UPDATE students s
    SET class_id = c.id
    FROM classes c
    WHERE s.class_id IS NULL
      AND c.user_id = s.user_id
      AND c.school_year = 2026
      AND c.name = '1반'
  `;

  await rawSql`
    CREATE TABLE IF NOT EXISTS abc_records (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      date DATE NOT NULL,
      time_context VARCHAR(200) DEFAULT '',
      antecedent TEXT DEFAULT '',
      behavior TEXT DEFAULT '',
      consequence TEXT DEFAULT '',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;

  await rawSql`
    CREATE TABLE IF NOT EXISTS monitor_records (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      date DATE NOT NULL,
      behavior VARCHAR(200) DEFAULT '',
      frequency INTEGER DEFAULT 0,
      duration REAL DEFAULT 0,
      intensity INTEGER DEFAULT 0,
      alternative VARCHAR(10) DEFAULT 'N',
      latency REAL DEFAULT 0,
      dbr REAL DEFAULT 0,
      phase VARCHAR(10) DEFAULT 'A',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;

  await rawSql`
    CREATE TABLE IF NOT EXISTS qabf_data (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      responses JSONB NOT NULL DEFAULT '[]',
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(student_id)
    )
  `;

  await rawSql`
    CREATE TABLE IF NOT EXISTS bip_data (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      alt TEXT DEFAULT '',
      fct TEXT DEFAULT '',
      crit TEXT DEFAULT '',
      prev TEXT DEFAULT '',
      teach TEXT DEFAULT '',
      reinf TEXT DEFAULT '',
      resp TEXT DEFAULT '',
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(student_id)
    )
  `;

  await rawSql`
    CREATE TABLE IF NOT EXISTS fidelity_records (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      date DATE NOT NULL,
      score INTEGER DEFAULT 0,
      total INTEGER DEFAULT 4,
      items VARCHAR(20) DEFAULT '',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;

  // 기존 DB 마이그레이션: 어떤 항목을 체크했는지 복원하기 위한 items 컬럼
  await rawSql`ALTER TABLE fidelity_records ADD COLUMN IF NOT EXISTS items VARCHAR(20) DEFAULT ''`;

  await rawSql`
    CREATE TABLE IF NOT EXISTS sz_records (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      date DATE NOT NULL,
      reason VARCHAR(100) DEFAULT '',
      in_time VARCHAR(10) DEFAULT '',
      out_time VARCHAR(10) DEFAULT '',
      strategy VARCHAR(200) DEFAULT '',
      intervention VARCHAR(50) DEFAULT '',
      returned VARCHAR(10) DEFAULT 'N',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;

  await rawSql`
    CREATE TABLE IF NOT EXISTS chat_history (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      role VARCHAR(20) NOT NULL,
      content TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;

  // RAISD — Reinforcer Assessment for Individuals with Severe Disabilities.
  // State (one row per student). responses is a JSONB shaped like the survey.
  await rawSql`
    CREATE TABLE IF NOT EXISTS raisd_assessments (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      responses JSONB NOT NULL DEFAULT '{}',
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(student_id)
    )
  `;

  // Problem-behavior priority checklist (state, one row per student).
  // responses: 9-item array of 0..4.  total: cached sum.
  await rawSql`
    CREATE TABLE IF NOT EXISTS priority_checklist (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      responses JSONB NOT NULL DEFAULT '[]',
      total INTEGER DEFAULT 0,
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(student_id)
    )
  `;

  // Observation periods — explicit Phase markers (baseline / Tier 1 / 2 / 3).
  // Allows the eval chart to draw real Phase lines instead of guessing.
  await rawSql`
    CREATE TABLE IF NOT EXISTS observation_periods (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      tier VARCHAR(20) NOT NULL,
      start_date DATE NOT NULL,
      end_date DATE NULL,
      note TEXT DEFAULT '',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;

  // IEPBS 모듈1 (출발점 / 학습자 분석). One row per student.
  // data(JSONB)에 입력 5블록(보호자 면담·교사 관찰·FBA·강점·생태학적 환경)과
  // 산출물 3블록(생활지원 요구·기능 목록화·수행 가능 수준)을 함께 저장.
  // 행동문제를 '문제'가 아니라 '지원 요구의 신호'로 해석하는 IEP 출발점.
  await rawSql`
    CREATE TABLE IF NOT EXISTS student_startpoint (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      data JSONB NOT NULL DEFAULT '{}',
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(student_id)
    )
  `;

  // PBS 기초 설문조사 (Tier 1 실태조사) — 반·학기 단위 1행. responses(JSONB).
  // 학생문제행동 실태 + 학교 규칙(기대행동) 수립용 12문항.
  await rawSql`
    CREATE TABLE IF NOT EXISTS pbs_base_survey (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      class_id INTEGER REFERENCES classes(id) ON DELETE CASCADE,
      semester INTEGER NOT NULL DEFAULT 1,
      responses JSONB NOT NULL DEFAULT '{}',
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(class_id, semester)
    )
  `;

  // 학교 규칙 수립을 위한 조사서 (Tier 1) — 반·학기 단위 1행. responses(JSONB).
  // 심각·사소한 문제행동 실태, 활동별 발생 가능성·순위, 필요한 변화 등 5개 문항.
  await rawSql`
    CREATE TABLE IF NOT EXISTS school_rules_survey (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      class_id INTEGER REFERENCES classes(id) ON DELETE CASCADE,
      semester INTEGER NOT NULL DEFAULT 1,
      responses JSONB NOT NULL DEFAULT '{}',
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(class_id, semester)
    )
  `;

  // 학급관리 체크리스트 (Tier 1) — 반·학기 단위 1행. responses(JSONB).
  // 부록2(학급관리실행 검사지 10문항 0~3) + 부록3(행동문제해결력 척도 30문항 0~4).
  await rawSql`
    CREATE TABLE IF NOT EXISTS class_mgmt_checklist (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      class_id INTEGER REFERENCES classes(id) ON DELETE CASCADE,
      semester INTEGER NOT NULL DEFAULT 1,
      responses JSONB NOT NULL DEFAULT '{}',
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(class_id, semester)
    )
  `;

  // Class-level PBS state (Tier 1) — class goal, points, rewards.
  // NOTE: scoped to (class_id, semester) — one PBS state per 반 per 학기 per
  // 학년도 (the school year is implied by the class). The composite UNIQUE
  // index + legacy-constraint drop + backfill all live in ensureTierScoping().
  await rawSql`
    CREATE TABLE IF NOT EXISTS class_pbs_state (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      class_id INTEGER REFERENCES classes(id) ON DELETE CASCADE,
      semester INTEGER DEFAULT 1,
      goal TEXT DEFAULT '',
      target_points INTEGER DEFAULT 100,
      current_points INTEGER DEFAULT 0,
      rewards JSONB NOT NULL DEFAULT '[]',
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `;

  // Family communication letters — log per student (each letter sent home).
  // Allows reprinting / reviewing what was previously communicated.
  await rawSql`
    CREATE TABLE IF NOT EXISTS family_letters (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      category VARCHAR(50) DEFAULT '',
      subject VARCHAR(200) DEFAULT '',
      body TEXT NOT NULL,
      sent_date DATE DEFAULT CURRENT_DATE,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;

  // 1020(피드백 3차 ①): 위기 시나리오(Acting-Out Cycle 7단계) 저장 — "저장이 어디에 되는지, 다시 찾기".
  // 학생별 이력(semester 없음, family_letters·sz_records 관례). FK CASCADE로 학생·샘플·체험 계정 삭제 시 함께 정리.
  await rawSql`
    CREATE TABLE IF NOT EXISTS crisis_scenarios (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      situation TEXT NOT NULL DEFAULT '',
      output TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `;

  // CICO (Check-In/Check-Out) — Tier 2 standard intervention.
  // One row per student per day.
  //   periods  — JSONB array of strings, customizable per student/day
  //              e.g. ["1교시 국어", "2교시 수학", "3교시", "종례"]
  //   scores   — JSONB object keyed by period name, value is {score, comment}
  //              e.g. { "2교시 수학": { "score": 3, "comment": "자리이탈 0회" } }
  await rawSql`
    CREATE TABLE IF NOT EXISTS cico_records (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      date DATE NOT NULL,
      goals JSONB NOT NULL DEFAULT '[]',
      periods JSONB NOT NULL DEFAULT '[]',
      scores JSONB NOT NULL DEFAULT '{}',
      check_in_time VARCHAR(10) DEFAULT '',
      check_out_time VARCHAR(10) DEFAULT '',
      comment TEXT DEFAULT '',
      total_score INTEGER DEFAULT 0,
      max_score INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(student_id, date)
    )
  `;
  // Backfill for existing deployments that were created before periods column
  await rawSql`ALTER TABLE cico_records ADD COLUMN IF NOT EXISTS periods JSONB NOT NULL DEFAULT '[]'`;

  // Per-user LLM (LM Studio) connection settings — moved from localStorage so
  // settings follow the user across devices and don't leak across accounts on
  // a shared browser. One row per user (user_id is PK).
  await rawSql`
    CREATE TABLE IF NOT EXISTS user_llm_configs (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      endpoint TEXT NOT NULL,
      model VARCHAR(200) DEFAULT '',
      max_tokens INTEGER DEFAULT 8000,
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `;
  // 2-모델 구성: `model`은 품질(기본) 모델, `model_fast`는 짧은/상호작용 작업용 빠른 모델.
  await rawSql`ALTER TABLE user_llm_configs ADD COLUMN IF NOT EXISTS model_fast VARCHAR(200) DEFAULT ''`;

  // 전체 공용 LLM 설정(모든 선생님이 같은 연결을 사용). 단일 행(id=1)만 존재.
  // 기존 user_llm_configs(계정별)는 호환을 위해 남겨두되, 더 이상 사용하지 않는다.
  await ensureGlobalLlmConfig();

  // IEP (개별화교육계획) goals — one row per goal/standard per student.
  // Built from the 2022 기본교육과정 성취기준 DB:
  //   standard_*  — the chosen achievement standard (code + text + 교과/영역/학년)
  //   semester_goal / plop — 학기목표 + 현행수준
  //   crit_*      — 평가 기준 (rate=독립 수행 %, freq=10회 중 성공 횟수) start→end ramp
  //   monthly     — JSONB array [{month, goal, content, methods:[], eval}] (월별 점증)
  //   semestral_eval — 학기말 종합 평가(서술형)
  await rawSql`
    CREATE TABLE IF NOT EXISTS iep_goals (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      school_year INTEGER DEFAULT 0,
      subject VARCHAR(50) DEFAULT '',
      grade_code INTEGER DEFAULT 0,
      area VARCHAR(120) DEFAULT '',
      standard_code VARCHAR(40) DEFAULT '',
      standard_text TEXT DEFAULT '',
      semester INTEGER DEFAULT 1,
      semester_goal TEXT DEFAULT '',
      plop TEXT DEFAULT '',
      crit_type VARCHAR(20) DEFAULT 'rate',
      crit_start INTEGER DEFAULT 30,
      crit_end INTEGER DEFAULT 80,
      monthly JSONB NOT NULL DEFAULT '[]',
      semestral_eval TEXT DEFAULT '',
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `;
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS school_year INTEGER DEFAULT 0`;
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS eval_foci JSONB NOT NULL DEFAULT '[]'`;
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS support_tier VARCHAR(40) NOT NULL DEFAULT ''`;
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS task_steps JSONB NOT NULL DEFAULT '[]'`;
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS chain_type VARCHAR(20) NOT NULL DEFAULT 'forward'`;
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS prompt_system VARCHAR(20) NOT NULL DEFAULT 'mtl'`;
  // P2: 실제 데이터로서의 Tier 연동 — 소속 Tier 2 소그룹 FK(소프트, 하드 제약 없이 nullable).
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS tier2_group_id INTEGER`;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_iep_goals_student ON iep_goals(student_id)`;

  // 0720: 관련 성취기준 다중 선택(연수자료 22~26p 양식) — 대표 외 추가 선택 목록.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS related_stds JSONB NOT NULL DEFAULT '[]'`;
  // 0903(B안): 성취기준별 도달 목표 [{code, std, goal}] — 선택한 성취기준마다 학생 수준으로 조정한 목표 1개.
  // 학기목표 한 문장은 이 묶음의 요약이고, 평가초점·월별 계획은 이 목록에서 파생한다.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS std_goals JSONB NOT NULL DEFAULT '[]'`;
  // 0908(기능중심 IEP — 경로B): {func, skill, alt} — 행동 기능·핵심기술·대체행동(단기목표). 경로A 저장본은 {}.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS func_plan JSONB NOT NULL DEFAULT '{}'`;
  // 0915: '기회 중 성공 횟수' 평가의 분모(기회 수) — 5·10·20. 예전 목표는 10회.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS crit_of INTEGER NOT NULL DEFAULT 10`;
  await ensureIepStatusCol(); // 1101(mds/54 §5·§7 4단계, D1): IEP 목표 초안 상태('active'|'draft')
  // 0719 피드백: 대체행동 발생 빈도(문제행동 빈도와 분리 기록).
  await rawSql`ALTER TABLE monitor_records ADD COLUMN IF NOT EXISTS alt_freq INTEGER DEFAULT 0`;
  // 1001(현장 엑셀·ChatGPT 분석 → 결과 평가 SCED 그래프): 학교에 있었던 시간(시간당 발생률) + 그날 메모(배경사건 표식).
  await rawSql`ALTER TABLE monitor_records ADD COLUMN IF NOT EXISTS obs_hours REAL`;
  await rawSql`ALTER TABLE monitor_records ADD COLUMN IF NOT EXISTS note VARCHAR(300) DEFAULT ''`;
  // 1002(mds/47 ②·③): 기준변경 기준값 스냅숏 · 교대중재 조건 이름.
  await rawSql`ALTER TABLE monitor_records ADD COLUMN IF NOT EXISTS criterion REAL NULL`;
  await rawSql`ALTER TABLE monitor_records ADD COLUMN IF NOT EXISTS condition VARCHAR(50) DEFAULT ''`;
  await rawSql`ALTER TABLE monitor_records ADD COLUMN IF NOT EXISTS tier VARCHAR(50) DEFAULT ''`; // ④ 중다기초선 층
  // 0719 피드백: 표적행동 조작적 정의 + 메이거식 행동목표를 BIP에 저장.
  await rawSql`ALTER TABLE bip_data ADD COLUMN IF NOT EXISTS opdef TEXT NOT NULL DEFAULT ''`;
  await rawSql`ALTER TABLE bip_data ADD COLUMN IF NOT EXISTS bgoal TEXT NOT NULL DEFAULT ''`;
  // 0814 전문가 자문: 행동목표를 IEP에 반영하는 방식은 '선택의 문제' —
  // 'iep'(개별화 목표로 가져감) | 'subject'(교과 목표에 녹임) | ''(미선택).
  await rawSql`ALTER TABLE bip_data ADD COLUMN IF NOT EXISTS bgoal_dest VARCHAR(20) NOT NULL DEFAULT ''`;
  // 0822 워크플로 개편: 행동기능 가설문 + 초기면담지(JSON).
  await rawSql`ALTER TABLE bip_data ADD COLUMN IF NOT EXISTS hypothesis TEXT NOT NULL DEFAULT ''`;
  await rawSql`ALTER TABLE bip_data ADD COLUMN IF NOT EXISTS interview JSONB NOT NULL DEFAULT '{}'`;
  // 0914(홍준표 부록 반영): ABC 배경사건(setting event — 수면 부족·투약 변경 등 그날의 조건) + BIP 실행 역할분담표.
  await rawSql`ALTER TABLE abc_records ADD COLUMN IF NOT EXISTS setting_event VARCHAR(300) DEFAULT ''`;
  await rawSql`ALTER TABLE bip_data ADD COLUMN IF NOT EXISTS roles JSONB NOT NULL DEFAULT '[]'`;
  // 1002(mds/47 ①): 단일대상설계 고르기 — design('AB'|'ABAB'|'CC'|'ATD'|'MBL'), 설계별 설정, 지금 설계 시작일(바뀔 때 서버가 찍음).
  await rawSql`ALTER TABLE bip_data ADD COLUMN IF NOT EXISTS design VARCHAR(20) NOT NULL DEFAULT 'AB'`;
  await rawSql`ALTER TABLE bip_data ADD COLUMN IF NOT EXISTS design_cfg JSONB NOT NULL DEFAULT '{}'`;
  await rawSql`ALTER TABLE bip_data ADD COLUMN IF NOT EXISTS design_since DATE NULL`;

  // 대시보드 위젯 배치(gridstack) — 사용자·대시보드별 레이아웃 JSON 저장.
  await rawSql`
    CREATE TABLE IF NOT EXISTS user_dash_layouts (
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      dash_key VARCHAR(20) NOT NULL,
      layout JSONB NOT NULL DEFAULT '[]',
      updated_at TIMESTAMP DEFAULT NOW(),
      PRIMARY KEY (user_id, dash_key)
    )
  `;

  // 3-Tier scoping correction (Tier 1 per 반/학기, Tier 2 소그룹, Tier 3 개별).
  await ensureTierScoping();

  // AI 사용량 로깅 + 클라우드 단가 + 앱 설정(환율).
  await ensureUsageSchema();
}

/**
 * Corrected 3-Tier scoping schema. Idempotent and safe to run repeatedly, so
 * the Tier-1 / Tier-2 API handlers call it inline as a self-heal net (mirroring
 * the iep.js pattern) in case `/api/migrate` hasn't run yet.
 *
 * Model:
 *   Tier 1 (PBS)   — one row per (class_id, semester). 학년도는 class에 내포.
 *   Tier 2 (소그룹) — tier2_groups: 반·학기 안에서 선택한 몇몇 학생의 소그룹.
 *                     tier2_group_members: 소그룹 구성원(학생).
 *   Tier 3 (개별)  — tier2_group_members.tier3 = true 인 구성원(그 중 일부).
 */
export async function ensureTierScoping() {
  // --- Tier 1: rescope class_pbs_state from per-user to (class_id, semester) ---
  await rawSql`ALTER TABLE class_pbs_state ADD COLUMN IF NOT EXISTS class_id INTEGER REFERENCES classes(id) ON DELETE CASCADE`;
  await rawSql`ALTER TABLE class_pbs_state ADD COLUMN IF NOT EXISTS semester INTEGER DEFAULT 1`;
  await rawSql`UPDATE class_pbs_state SET semester = 1 WHERE semester IS NULL`;
  // Backfill legacy per-user rows onto that teacher's earliest class.
  await rawSql`
    UPDATE class_pbs_state p
    SET class_id = (
      SELECT c.id FROM classes c
      WHERE c.user_id = p.user_id
      ORDER BY c.school_year ASC, c.name ASC
      LIMIT 1
    )
    WHERE p.class_id IS NULL AND p.user_id IS NOT NULL
  `;
  // Drop the old UNIQUE(user_id) (auto-named ..._user_id_key) and enforce the
  // new composite uniqueness via an index.
  await rawSql`ALTER TABLE class_pbs_state DROP CONSTRAINT IF EXISTS class_pbs_state_user_id_key`;
  await rawSql`CREATE UNIQUE INDEX IF NOT EXISTS uq_class_pbs_class_sem ON class_pbs_state(class_id, semester)`;

  // --- Tier 2: small-group entity scoped to (class_id, semester) ---
  await rawSql`
    CREATE TABLE IF NOT EXISTS tier2_groups (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      class_id INTEGER REFERENCES classes(id) ON DELETE CASCADE,
      semester INTEGER DEFAULT 1,
      name VARCHAR(100) NOT NULL,
      note TEXT DEFAULT '',
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(class_id, semester, name)
    )
  `;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_tier2_groups_class_sem ON tier2_groups(class_id, semester)`;

  // --- Tier 2 membership + Tier 3 flag (Tier 3 ⊂ Tier 2 ⊂ class) ---
  await rawSql`
    CREATE TABLE IF NOT EXISTS tier2_group_members (
      id SERIAL PRIMARY KEY,
      group_id INTEGER REFERENCES tier2_groups(id) ON DELETE CASCADE,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      tier3 BOOLEAN DEFAULT false,
      created_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(group_id, student_id)
    )
  `;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_tier2_members_group ON tier2_group_members(group_id)`;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_tier2_members_student ON tier2_group_members(student_id)`;
}

// Cached one-shot for the request hot path: the Tier-1/Tier-2 API handlers call
// this so the DDL runs at most once per warm serverless instance (not on every
// request). On failure the cache is cleared so the next request can retry.
let tierScopingPromise = null;
export function ensureTierScopingCached() {
  if (!tierScopingPromise) {
    tierScopingPromise = ensureTierScoping().catch((err) => {
      tierScopingPromise = null;
      throw err;
    });
  }
  return tierScopingPromise;
}

// 선생님별 사용 Tier 컬럼 (자가치유 — me/login/register API가 요청 시점에 보정).
// used_tiers: '1,2,3' 형식 CSV. ''(기본)=미설정 → 전체 메뉴 표시 + 홈에서 설정 유도.
export async function ensureUserTierCol() {
  await rawSql`ALTER TABLE users ADD COLUMN IF NOT EXISTS used_tiers VARCHAR(20) NOT NULL DEFAULT ''`;
}

let userTierColPromise = null;
export function ensureUserTierColCached() {
  if (!userTierColPromise) {
    userTierColPromise = ensureUserTierCol().catch((err) => {
      userTierColPromise = null;
      throw err;
    });
  }
  return userTierColPromise;
}

// 사용자 역할(role) 컬럼 — 'user'(교사, 기본) | 'admin'(운영자·답변자).
// 관리자 페이지(가입자 관리)와 Q&A 게시판 답변 권한이 사용한다.
// 자가치유 — login/register/me/admin API가 요청 시점에 보정.
//
// 부트스트랩: 관리자 페이지는 관리자만 들어갈 수 있어 최초 1명은 코드가 만들어야
// 한다. 시스템에 관리자가 한 명도 없을 때만 소유자 계정을 자동 승격한다
// (관리자가 이미 있으면 아무것도 하지 않으므로, UI에서 한 승격/해제와 충돌하지 않음).
export const BOOTSTRAP_ADMIN_EMAIL = 'cwygp@naver.com';

// 관리자가 0명일 때만 소유자 계정을 승격한다 — 언제 몇 번을 불러도 안전(멱등).
// login/register가 소유자 이메일에 한해 직접 호출해, 웜 인스턴스에서 캐시된
// ensure가 건너뛰더라도 가입/로그인 즉시 승격이 반영되게 한다.
export async function bootstrapAdminIfNone() {
  await rawSql`
    UPDATE users SET role = 'admin'
    WHERE email = ${BOOTSTRAP_ADMIN_EMAIL}
      AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'admin')
  `;
}

export async function ensureUserRoleCol() {
  await rawSql`ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'user'`;
  await bootstrapAdminIfNone();
}

let userRoleColPromise = null;
export function ensureUserRoleColCached() {
  if (!userRoleColPromise) {
    userRoleColPromise = ensureUserRoleCol().catch((err) => {
      userRoleColPromise = null;
      throw err;
    });
  }
  return userRoleColPromise;
}

// 체험 계정(mds/46 D1, 1001) — 로그인 창 '▶ 3분 체험하기'가 누를 때마다 임시 사용자를 하나 만든다.
//   is_demo   : 체험 사용자 표시. 24시간 지나면 다음 체험 시작 때 지운다(학급·학생·기록은 CASCADE).
//   demo_ip   : 생성 횟수 제한용 IP 해시(원문 IP는 저장하지 않음).
// 자가치유 — /api/auth/demo·/api/me·관리자 목록이 요청 시점에 보정.
export async function ensureUserDemoCol() {
  await rawSql`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT FALSE`;
  await rawSql`ALTER TABLE users ADD COLUMN IF NOT EXISTS demo_ip VARCHAR(64) NOT NULL DEFAULT ''`;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_users_demo ON users(is_demo, created_at) WHERE is_demo = TRUE`;
}

let userDemoColPromise = null;
export function ensureUserDemoColCached() {
  if (!userDemoColPromise) {
    userDemoColPromise = ensureUserDemoCol().catch((err) => {
      userDemoColPromise = null;
      throw err;
    });
  }
  return userDemoColPromise;
}

// 화면 모양 선택(mds/54 §4-2, 1101) — ''(고른 적 없음 → 기존 디자인) | 'new' | 'legacy'.
//   추가만(기존 열 변경 없음). 자가치유 — login/register/me API가 요청 시점에 보정.
export async function ensureUserUiModeCol() {
  await rawSql`ALTER TABLE users ADD COLUMN IF NOT EXISTS ui_mode VARCHAR(10) NOT NULL DEFAULT ''`;
}

let userUiModeColPromise = null;
export function ensureUserUiModeColCached() {
  if (!userUiModeColPromise) {
    userUiModeColPromise = ensureUserUiModeCol().catch((err) => {
      userUiModeColPromise = null;
      throw err;
    });
  }
  return userUiModeColPromise;
}

// 세션 토큰 버전(mds/58 auth-24, 1104) — 로그아웃 때 +1, JWT의 tv와 다르면 그 토큰은 무효(lib/sessionVersion.js).
//   추가만(기존 열 변경 없음). 기존 행은 0 → tv 없는 옛 토큰(0으로 봄)도 그대로 통과.
//   자가치유 — lib/auth.js requireAuth·login·logout이 요청 시점에 보정.
export async function ensureUserTokenVersionCol() {
  await rawSql`ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version INTEGER NOT NULL DEFAULT 0`;
}

let userTokenVersionColPromise = null;
export function ensureUserTokenVersionColCached() {
  if (!userTokenVersionColPromise) {
    userTokenVersionColPromise = ensureUserTokenVersionCol().catch((err) => {
      userTokenVersionColPromise = null;
      throw err;
    });
  }
  return userTokenVersionColPromise;
}

// IEP 목표 상태(mds/54 §5, 4단계 D1 초안 저장) — 'active'(기본·기존 행 전부) | 'draft'(새 디자인에서 학기목표만 적고 저장).
//   추가만(기존 열 변경 없음). 초안은 목표 수·현황판·달력·인쇄·나이스 복사·그래프 집계에서 뺀다(COUNT에 status <> 'draft').
//   자가치유 — iep API(POST/PUT)·summary·calendar·chart API가 요청 시점에 보정(dashboard는 42703 재시도로 runMigrations).
export async function ensureIepStatusCol() {
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS status VARCHAR(10) NOT NULL DEFAULT 'active'`;
}

let iepStatusColPromise = null;
export function ensureIepStatusColCached() {
  if (!iepStatusColPromise) {
    iepStatusColPromise = ensureIepStatusCol().catch((err) => {
      iepStatusColPromise = null;
      throw err;
    });
  }
  return iepStatusColPromise;
}

// IEP 목표 저장(POST/PUT)용 열 자가 치유 묶음 — 예전엔 pages/api/students/[studentId]/iep.js가 저장마다 13줄 ALTER를 돌렸다.
//   같은 ALTER를 그대로 옮기고 인스턴스당 1번만 돈다(실패하면 캐시를 비워 다음 저장에서 다시). mds/56 #18.
export async function ensureIepGoalCols() {
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS eval_foci JSONB NOT NULL DEFAULT '[]'`;
  // 모듈4: 지원 수준(Tier) 컬럼 자가 치유.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS support_tier VARCHAR(40) NOT NULL DEFAULT ''`;
  // 과제 분석(critType='task') 단계 목록 컬럼 자가 치유.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS task_steps JSONB NOT NULL DEFAULT '[]'`;
  // 과제 분석 교수 순서(연쇄)·촉진 체계 컬럼 자가 치유.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS chain_type VARCHAR(20) NOT NULL DEFAULT 'forward'`;
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS prompt_system VARCHAR(20) NOT NULL DEFAULT 'mtl'`;
  // P2: 실제 데이터로서의 Tier 연동 — 소속 Tier 2 소그룹 FK(소프트, nullable) 자가 치유.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS tier2_group_id INTEGER`;
  // 0720: 관련 성취기준 다중 선택 컬럼 자가 치유.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS related_stds JSONB NOT NULL DEFAULT '[]'`;
  // 0720(P15, 현장 피드백): 학기 수준 교육내용·교육방법 — 월별 생성 전에 방향을 잡는 칸.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS sem_content TEXT NOT NULL DEFAULT ''`;
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS sem_methods TEXT NOT NULL DEFAULT ''`;
  // 0903(B안): 성취기준별 도달 목표 [{code, std, goal}].
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS std_goals JSONB NOT NULL DEFAULT '[]'`;
  // 0908(기능중심 IEP — 경로B): {func, skill, alt}.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS func_plan JSONB NOT NULL DEFAULT '{}'`;
  // 0915: 기회 중 성공 횟수의 분모(5·10·20) 자가 치유.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS crit_of INTEGER NOT NULL DEFAULT 10`;
  // 1101(새 디자인 4단계, D1): 초안 상태 'active'|'draft' 자가 치유.
  await rawSql`ALTER TABLE iep_goals ADD COLUMN IF NOT EXISTS status VARCHAR(10) NOT NULL DEFAULT 'active'`;
}

let iepGoalColsPromise = null;
export function ensureIepGoalColsCached() {
  if (!iepGoalColsPromise) {
    iepGoalColsPromise = ensureIepGoalCols().catch((err) => {
      iepGoalColsPromise = null;
      throw err;
    });
  }
  return iepGoalColsPromise;
}

// ---- Q&A 게시판 (질문 게시판) — mds/28 Part B ------------------------------
// 사람 관리자(role='admin')가 답변하는 게시판. AI 채팅(chatExpert)과는 별개.
//   qa_questions — 질문. user_id는 SET NULL(탈퇴해도 글 유지).
//                  is_private=true면 작성자·관리자만 열람.
//                  status: 'open'(답변대기) | 'answered'(답변완료, 첫 답변 시 전환).
//   qa_answers   — 답변(관리자). 추가 답변/스레드 확장을 위해 별도 테이블.
export async function ensureQaSchema() {
  await rawSql`
    CREATE TABLE IF NOT EXISTS qa_questions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      title VARCHAR(200) NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      category VARCHAR(50) DEFAULT '',
      is_private BOOLEAN DEFAULT false,
      status VARCHAR(20) DEFAULT 'open',
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `;
  await rawSql`
    CREATE TABLE IF NOT EXISTS qa_answers (
      id SERIAL PRIMARY KEY,
      question_id INTEGER REFERENCES qa_questions(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_qa_questions_status ON qa_questions(status, id)`;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_qa_questions_user ON qa_questions(user_id)`;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_qa_answers_question ON qa_answers(question_id, id)`;
  // 관리자 질문 창구(mds/67) — 같은 표를 쓰되 audience 로 가른다.
  //   audience: 'all'(선생님 게시판) | 'admin'(관리자만 보는 질문, AI 가 답함)
  //   ai_state: 'off' | 'wait'(답 기다림) | 'working'(답 쓰는 중) | 'done' | 'error'
  //   qa_answers.is_ai: AI 가 쓴 답(user_id 는 NULL)
  await rawSql`ALTER TABLE qa_questions ADD COLUMN IF NOT EXISTS audience VARCHAR(10) DEFAULT 'all'`;
  await rawSql`ALTER TABLE qa_questions ADD COLUMN IF NOT EXISTS ai_state VARCHAR(10) DEFAULT 'off'`;
  await rawSql`ALTER TABLE qa_questions ADD COLUMN IF NOT EXISTS ai_error TEXT DEFAULT ''`;
  await rawSql`ALTER TABLE qa_answers ADD COLUMN IF NOT EXISTS is_ai BOOLEAN DEFAULT false`;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_qa_questions_ai ON qa_questions(ai_state, id)`;
  // 관리자 질문 첨부(mds/67 2묶음) — 그림(브라우저에서 줄여 보냄)·PDF 를 DB 에 둔다.
  //   question_id NULL = 올렸지만 아직 질문에 묶이지 않음(질문 등록 때 묶는다).
  await rawSql`
    CREATE TABLE IF NOT EXISTS qa_files (
      id SERIAL PRIMARY KEY,
      question_id INTEGER REFERENCES qa_questions(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      kind VARCHAR(10) NOT NULL,
      name VARCHAR(200) NOT NULL DEFAULT '',
      mime VARCHAR(50) NOT NULL,
      size INTEGER NOT NULL DEFAULT 0,
      data BYTEA NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_qa_files_question ON qa_files(question_id, id)`;
  //   complete: 큰 PDF 는 조각으로 나눠 올린다 — 마지막 조각까지 오면 true.
  //   purged_at: AI 답이 달리면 감시 프로그램이 내용을 비우고(맥에 보관) 이 시각을 적는다 — 무료 DB 용량 보호.
  await rawSql`ALTER TABLE qa_files ADD COLUMN IF NOT EXISTS complete BOOLEAN DEFAULT true`;
  await rawSql`ALTER TABLE qa_files ADD COLUMN IF NOT EXISTS purged_at TIMESTAMP`;
}

let qaSchemaPromise = null;
export function ensureQaSchemaCached() {
  if (!qaSchemaPromise) {
    qaSchemaPromise = ensureQaSchema().catch((err) => {
      qaSchemaPromise = null;
      throw err;
    });
  }
  return qaSchemaPromise;
}

// ---- AI 전문가 채팅 스레드(대화방) — mds/28 Part C --------------------------
// 메시지는 기존 chat_history를 재사용하고 thread_id 컬럼만 추가한다
// (thread_id NULL = 스레드 도입 전 과거 기록).
//   chat_threads.mode — 전문가 모드: 'pbs' | 'iep' | 'crisis' | 'free' | 'guide'(사이트 사용법)
//   chat_threads.student_id — (P3 대비) 학생 맥락 상담용 소프트 FK, nullable.
export async function ensureChatThreads() {
  await rawSql`
    CREATE TABLE IF NOT EXISTS chat_threads (
      id SERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      title VARCHAR(200) DEFAULT '',
      mode VARCHAR(30) DEFAULT 'pbs',
      student_id INTEGER,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `;
  await rawSql`ALTER TABLE chat_history ADD COLUMN IF NOT EXISTS thread_id INTEGER REFERENCES chat_threads(id) ON DELETE CASCADE`;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_chat_history_thread ON chat_history(thread_id, id)`;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_chat_threads_user ON chat_threads(user_id, updated_at)`;
}

let chatThreadsPromise = null;
export function ensureChatThreadsCached() {
  if (!chatThreadsPromise) {
    chatThreadsPromise = ensureChatThreads().catch((err) => {
      chatThreadsPromise = null;
      throw err;
    });
  }
  return chatThreadsPromise;
}

// 학생 강점/어려움 분리 컬럼 (자가치유 — students API가 요청 시점에 보정).
export async function ensureStudentProfileCols() {
  await rawSql`ALTER TABLE students ADD COLUMN IF NOT EXISTS strengths TEXT DEFAULT ''`;
  await rawSql`ALTER TABLE students ADD COLUMN IF NOT EXISTS difficulties TEXT DEFAULT ''`;
  // 0819(동료 피드백): 학교급만으로는 성취기준 추천 학년군을 좁힐 수 없다 →
  // 세부 학년(초1~6·중1~3·고1~3)을 저장. 빈 값이면 종전대로 학교급 기준으로만 동작.
  await rawSql`ALTER TABLE students ADD COLUMN IF NOT EXISTS grade VARCHAR(20) DEFAULT ''`;
  // 0824(온보딩): 샘플 체험용 학생 표시. TRUE인 학생은 '샘플 삭제'로 일괄 정리된다.
  await rawSql`ALTER TABLE students ADD COLUMN IF NOT EXISTS is_sample BOOLEAN DEFAULT FALSE`;
  // 1001: 샘플 시드가 monitor_records.obs_hours·note에 넣으므로 같은 자가치유에 묶는다(/api/migrate 전에도 동작).
  await rawSql`ALTER TABLE monitor_records ADD COLUMN IF NOT EXISTS obs_hours REAL`;
  await rawSql`ALTER TABLE monitor_records ADD COLUMN IF NOT EXISTS note VARCHAR(300) DEFAULT ''`;
  await rawSql`ALTER TABLE bip_data ADD COLUMN IF NOT EXISTS design VARCHAR(20) NOT NULL DEFAULT 'AB'`; // 1002 샘플A design:'ABAB'
  await rawSql`ALTER TABLE bip_data ADD COLUMN IF NOT EXISTS design_cfg JSONB NOT NULL DEFAULT '{}'`; // 1002 ② 샘플B 기준변경 설정
  await rawSql`ALTER TABLE monitor_records ADD COLUMN IF NOT EXISTS criterion REAL NULL`; // 1002 ② 샘플B 기준값
}

let studentColsPromise = null;
export function ensureStudentProfileColsCached() {
  if (!studentColsPromise) {
    studentColsPromise = ensureStudentProfileCols().catch((err) => {
      studentColsPromise = null;
      throw err;
    });
  }
  return studentColsPromise;
}

// 전체 공용 LLM 설정 테이블을 요청 시점에 보정한다(자가치유).
// 단일 행(id=1)만 사용하며, 모든 선생님이 같은 연결을 공유한다.
// `/api/migrate`가 아직 안 돌았어도 LLM 설정 저장/조회가 동작하도록 보장.
export async function ensureGlobalLlmConfig() {
  await rawSql`
    CREATE TABLE IF NOT EXISTS app_llm_config (
      id INTEGER PRIMARY KEY DEFAULT 1,
      endpoint TEXT NOT NULL DEFAULT 'http://localhost:1234/v1/chat/completions',
      model VARCHAR(200) DEFAULT '',
      model_fast VARCHAR(200) DEFAULT '',
      max_tokens INTEGER DEFAULT 8000,
      updated_at TIMESTAMP DEFAULT NOW(),
      CONSTRAINT app_llm_config_singleton CHECK (id = 1)
    )
  `;
  // 최초 1회: 기존 계정별 설정 중 가장 최근 값으로 공용 설정을 시드한다.
  // (user_llm_configs 가 아직 없을 수도 있으므로 존재할 때만)
  await rawSql`
    INSERT INTO app_llm_config (id, endpoint, model, model_fast, max_tokens)
    SELECT 1, endpoint, COALESCE(model, ''), COALESCE(model_fast, ''), COALESCE(max_tokens, 8000)
    FROM user_llm_configs
    WHERE endpoint IS NOT NULL AND endpoint <> ''
    ORDER BY updated_at DESC NULLS LAST
    LIMIT 1
    ON CONFLICT (id) DO NOTHING
  `.catch(() => { /* user_llm_configs 부재 등은 무시 — 빈 공용 설정으로 시작 */ });
}

let llmConfigPromise = null;
export function ensureLlmConfigCached() {
  if (!llmConfigPromise) {
    llmConfigPromise = ensureGlobalLlmConfig().catch((err) => {
      llmConfigPromise = null;
      throw err;
    });
  }
  return llmConfigPromise;
}

// ---- AI 사용량 로깅 + 클라우드 단가 + 앱 설정 --------------------------------
// 요청별 토큰 사용량(prompt/completion/total)을 저장해 기간·사용자·모델별로
// 집계하고, "클라우드로 전환하면 얼마?"를 시뮬레이션한다. 단가/환율은 편집 가능
// (관리 비밀번호 게이트). 실제 API 비용은 로컬 LM Studio라 0원 — 여기서 계산하는
// 비용은 모두 '클라우드 전환 시 예상치'이다.
//
// 시드 단가(USD / 100만 토큰) — 2026-09-03 각 사 공식 가격표 기준(표준 등급, 캐시/배치 할인 미적용).
// PRICING_SEED_VERSION 을 올리면 다음 요청 때 시드 행은 upsert(단가·메모·정렬 갱신)되고,
// RETIRED_MODELS 에 적힌 구형 행은 삭제된다. 관리자가 UI에서 직접 추가한 행은 건드리지 않는다.
// 같은 버전 안에서는 ON CONFLICT DO NOTHING 이라 관리자 수정값이 유지된다.
export const PRICING_SEED_VERSION = '2026-09-03';

const SEED_MODEL_PRICING = [
  // [provider, model, input$/1M, output$/1M, note, sort]
  // Anthropic (Claude)
  ['Anthropic', 'Claude Fable 5.1', 10.0, 50.0, '최상위', 9],
  ['Anthropic', 'Claude Opus 5', 5.0, 25.0, '플래그십', 10],
  ['Anthropic', 'Claude Sonnet 5', 2.0, 10.0, '최신', 11],
  ['Anthropic', 'Claude Haiku 4.5', 1.0, 5.0, '경량', 12],
  // OpenAI (GPT) — GPT-5.6 계열 2026-07 GA, 2026-07-30 Terra/Luna 인하가 반영.
  ['OpenAI', 'GPT-5.6 Sol', 5.0, 30.0, '플래그십(2026-07)', 20],
  ['OpenAI', 'GPT-5.6 Terra', 2.0, 12.0, '', 21],
  ['OpenAI', 'GPT-5.6 Luna', 0.2, 1.2, '경량', 22],
  ['OpenAI', 'GPT-5.4 mini', 0.75, 4.5, '레거시', 23],
  ['OpenAI', 'GPT-5.4 nano', 0.2, 1.25, '최저가 · 레거시', 24],
  // Google (Gemini) — 3.6/3.7/3.8 Flash는 2027-01-01부터 2배 인상 예고.
  ['Google', 'Gemini 3.1 Pro', 2.0, 12.0, '최신 Pro · ≤200k', 30],
  ['Google', 'Gemini 3.8 Flash', 0.75, 3.75, '최신(2026-09) · 2027-01 2배 인상 예정', 31],
  ['Google', 'Gemini 3.7 Flash', 0.75, 3.75, '2027-01 2배 인상 예정', 32],
  ['Google', 'Gemini 3.5 Flash-Lite', 0.3, 2.5, '경량', 33],
  ['Google', 'Gemini 2.5 Flash-Lite', 0.1, 0.4, '최저가', 34],
  // Zhipu (GLM)
  ['Zhipu', 'GLM-5.3', 1.4, 4.4, '최신(2026-08)', 40],
  ['Zhipu', 'GLM-5.3-Flash', 0.08, 0.25, '경량', 41],
  ['Zhipu', 'GLM-5.2', 1.4, 4.4, '', 42],
  ['Zhipu', 'GLM-4.7', 0.6, 2.2, '', 43],
  // Alibaba (Qwen) — International(싱가포르) 엔드포인트 기준. 중국(베이징) 엔드포인트는 더 저렴.
  ['Alibaba', 'Qwen3.8-Max', 2.0, 6.0, '최신(2026-08)', 50],
  ['Alibaba', 'Qwen3.7-Plus', 0.4, 1.6, '≤256k · 한시 할인가', 51],
  ['Alibaba', 'Qwen3.6-Plus', 0.5, 3.0, '', 52],
  ['Alibaba', 'Qwen3.7-Flash', 0.03, 0.13, '≤32k · 최저가', 53],
  // DeepSeek — 피크(UTC 01-04, 06-10 평일 = KST 10-13, 15-19시) 단가. 비피크는 50%.
  ['DeepSeek', 'DeepSeek-V4-Pro', 1.32, 3.96, '피크 기준 · 비피크 50%', 60],
  ['DeepSeek', 'DeepSeek-V4-Flash', 0.44, 1.32, '피크 기준 · 비피크 50%', 61],
];

// 이전 시드에 있었으나 후속 모델로 대체된 행 — 버전 갱신 시 삭제.
const RETIRED_MODELS = [
  ['Anthropic', 'Claude Opus 4.8'],
  ['Anthropic', 'Claude Sonnet 4.6'],
  ['OpenAI', 'GPT-5.5'],
  ['OpenAI', 'GPT-5.4'],
  ['OpenAI', 'GPT-5.4 Mini'],
  ['OpenAI', 'GPT-4.1 nano'],
  ['OpenAI', 'GPT-4o mini'],
  ['OpenAI', 'GPT-4o'],
  ['Google', 'Gemini 3.5 Flash'],
  ['Google', 'Gemini 2.5 Pro'],
  ['Google', 'Gemini 2.5 Flash'],
  ['Zhipu', 'GLM-5'],
  ['Zhipu', 'GLM-4.6'],
  ['Alibaba', 'Qwen3.7-Max'],
  ['Alibaba', 'Qwen3.6-Flash'],
  ['Alibaba', 'Qwen-Flash'],
  ['DeepSeek', 'DeepSeek-V3 (chat)'],
  ['DeepSeek', 'DeepSeek-R1 (reasoner)'],
];

async function seedModelPricing() {
  const verR = await rawSql`SELECT value FROM app_settings WHERE key = 'pricing_seed_version'`;
  const current = verR.rows[0]?.value || '';
  const refresh = current !== PRICING_SEED_VERSION;

  if (refresh) {
    for (const [provider, model] of RETIRED_MODELS) {
      await rawSql`DELETE FROM ai_model_pricing WHERE provider = ${provider} AND model = ${model}`;
    }
  }

  for (const [provider, model, inp, outp, note, sort] of SEED_MODEL_PRICING) {
    if (refresh) {
      await rawSql`
        INSERT INTO ai_model_pricing (provider, model, input_per_mtok, output_per_mtok, note, sort_order, active)
        VALUES (${provider}, ${model}, ${inp}, ${outp}, ${note}, ${sort}, true)
        ON CONFLICT (provider, model) DO UPDATE SET
          input_per_mtok = EXCLUDED.input_per_mtok,
          output_per_mtok = EXCLUDED.output_per_mtok,
          note = EXCLUDED.note,
          sort_order = EXCLUDED.sort_order,
          active = true,
          updated_at = NOW()
      `;
    } else {
      await rawSql`
        INSERT INTO ai_model_pricing (provider, model, input_per_mtok, output_per_mtok, note, sort_order)
        VALUES (${provider}, ${model}, ${inp}, ${outp}, ${note}, ${sort})
        ON CONFLICT (provider, model) DO NOTHING
      `;
    }
  }

  if (refresh) {
    await rawSql`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES ('pricing_seed_version', ${PRICING_SEED_VERSION}, NOW())
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
    `;
  }
}

export async function ensureUsageSchema() {
  // 요청별 사용량 로그. user_id는 사용자가 삭제돼도 통계가 남도록 SET NULL.
  await rawSql`
    CREATE TABLE IF NOT EXISTS ai_usage_log (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      model VARCHAR(200) DEFAULT '',
      tier VARCHAR(20) DEFAULT '',
      label VARCHAR(160) DEFAULT '',
      prompt_tokens INTEGER DEFAULT 0,
      completion_tokens INTEGER DEFAULT 0,
      total_tokens INTEGER DEFAULT 0,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage_log(created_at)`;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_ai_usage_user ON ai_usage_log(user_id)`;

  // 클라우드 모델 단가(USD / 100만 토큰). provider+model 유일.
  await rawSql`
    CREATE TABLE IF NOT EXISTS ai_model_pricing (
      id SERIAL PRIMARY KEY,
      provider VARCHAR(60) NOT NULL,
      model VARCHAR(160) NOT NULL,
      input_per_mtok NUMERIC(12,4) DEFAULT 0,
      output_per_mtok NUMERIC(12,4) DEFAULT 0,
      note VARCHAR(200) DEFAULT '',
      active BOOLEAN DEFAULT true,
      sort_order INTEGER DEFAULT 100,
      updated_at TIMESTAMP DEFAULT NOW(),
      UNIQUE(provider, model)
    )
  `;

  // 앱 전역 설정(key/value) — 현재는 환율(usd_krw)만 사용.
  await rawSql`
    CREATE TABLE IF NOT EXISTS app_settings (
      key VARCHAR(60) PRIMARY KEY,
      value TEXT DEFAULT '',
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `;
  await rawSql`
    INSERT INTO app_settings (key, value)
    VALUES ('usd_krw', '1380')
    ON CONFLICT (key) DO NOTHING
  `;

  await seedModelPricing();
}

let usageSchemaPromise = null;
export function ensureUsageSchemaCached() {
  if (!usageSchemaPromise) {
    usageSchemaPromise = ensureUsageSchema().catch((err) => {
      usageSchemaPromise = null;
      throw err;
    });
  }
  return usageSchemaPromise;
}

// 0915(mds/31): 교수 프로그램 회기 기록 — 과제분석 단계 × 회기. 코드 + · − · P · I(갑 결정) + T(교사 수행).
export async function ensureProgramSessions() {
  await rawSql`
    CREATE TABLE IF NOT EXISTS program_sessions (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      goal_id INTEGER,
      goal_ref VARCHAR(10) NOT NULL DEFAULT 'iep',
      date DATE NOT NULL,
      session_no INTEGER NOT NULL DEFAULT 1,
      phase VARCHAR(12) NOT NULL DEFAULT 'teach',
      chain_type VARCHAR(20) NOT NULL DEFAULT 'forward',
      target_step INTEGER,
      steps_snapshot JSONB NOT NULL DEFAULT '[]',
      codes JSONB NOT NULL DEFAULT '[]',
      correct_count INTEGER DEFAULT 0,
      indep_count INTEGER DEFAULT 0,
      prompted_count INTEGER DEFAULT 0,
      scored_count INTEGER DEFAULT 0,
      pct NUMERIC(5,1) DEFAULT 0,
      note TEXT DEFAULT '',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_program_sessions_goal ON program_sessions(student_id, goal_id, date)`;
  // 0915(mds/32): 기록 형태 확장 — 과제분석(chain) 외 DTT 등. 기존 행은 자동으로 'chain'.
  await rawSql`ALTER TABLE program_sessions ADD COLUMN IF NOT EXISTS kind VARCHAR(12) NOT NULL DEFAULT 'chain'`;
  await rawSql`ALTER TABLE program_sessions ADD COLUMN IF NOT EXISTS program_id INTEGER`;
  await rawSql`ALTER TABLE program_sessions ADD COLUMN IF NOT EXISTS item_stats JSONB NOT NULL DEFAULT '[]'`;
  await rawSql`
    CREATE TABLE IF NOT EXISTS teaching_programs (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      goal_id INTEGER,
      kind VARCHAR(12) NOT NULL DEFAULT 'dtt',
      title VARCHAR(200) NOT NULL DEFAULT '',
      antecedent TEXT NOT NULL DEFAULT '',
      items JSONB NOT NULL DEFAULT '[]',
      reinforcement TEXT NOT NULL DEFAULT '',
      trials INTEGER NOT NULL DEFAULT 10,
      prompt_method VARCHAR(20) NOT NULL DEFAULT 'slp',
      error_correction VARCHAR(20) NOT NULL DEFAULT 'redo',
      presentation VARCHAR(12) NOT NULL DEFAULT 'rotate',
      mastery JSONB NOT NULL DEFAULT '{"type":"rate","pct":80,"runs":2}',
      status VARCHAR(12) NOT NULL DEFAULT 'active',
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `;
  await rawSql`CREATE INDEX IF NOT EXISTS idx_teaching_programs_student ON teaching_programs(student_id)`;
}

let programSessionsPromise = null;
export function ensureProgramSessionsCached() {
  if (!programSessionsPromise) {
    programSessionsPromise = ensureProgramSessions().catch((err) => {
      programSessionsPromise = null;
      throw err;
    });
  }
  return programSessionsPromise;
}

// 1020(피드백 3차 ①): 위기 시나리오 이력 — 요청 경로 자가치유(/api/migrate 전에도 동작). crisis-scenarios.js·all.js가 호출.
export async function ensureCrisisScenarios() {
  await rawSql`
    CREATE TABLE IF NOT EXISTS crisis_scenarios (
      id SERIAL PRIMARY KEY,
      student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
      situation TEXT NOT NULL DEFAULT '',
      output TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT NOW(),
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `;
}
let crisisScenariosPromise = null;
export function ensureCrisisScenariosCached() {
  if (!crisisScenariosPromise) {
    crisisScenariosPromise = ensureCrisisScenarios().catch((err) => {
      crisisScenariosPromise = null;
      throw err;
    });
  }
  return crisisScenariosPromise;
}
