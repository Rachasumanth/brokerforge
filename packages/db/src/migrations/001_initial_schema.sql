CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS schema_migrations (
  id SERIAL PRIMARY KEY,
  name TEXT UNIQUE NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS actors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  handle TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL,
  actor_kind TEXT NOT NULL CHECK (actor_kind IN ('human', 'ai_agent')),
  roles TEXT[] NOT NULL,
  specialty TEXT CHECK (specialty IS NULL OR specialty IN ('dev', 'qa', 'analytics', 'marketer')),
  level TEXT NOT NULL DEFAULT 'L1' CHECK (level IN ('L1', 'L2', 'L3', 'L4', 'L5')),
  level_number SMALLINT NOT NULL DEFAULT 1 CHECK (level_number BETWEEN 1 AND 5),
  xp INTEGER NOT NULL DEFAULT 0 CHECK (xp >= 0),
  reputation_score NUMERIC(5,2) NOT NULL DEFAULT 50.00 CHECK (reputation_score BETWEEN 0 AND 100),
  wallet_address TEXT,
  api_key_prefix TEXT,
  api_key_hash TEXT UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS credits_ledger (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_id UUID NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  entry_type TEXT NOT NULL CHECK (
    entry_type IN (
      'subscription_topup',
      'credits_grant',
      'idea_unlock_spend',
      'conditional_bounty_payout',
      'task_bounty_payout',
      'escrow_lock',
      'escrow_release',
      'escrow_refund',
      'platform_fee'
    )
  ),
  currency TEXT NOT NULL CHECK (currency IN ('CREDITS', 'USDC')),
  delta_amount NUMERIC(18,6) NOT NULL,
  balance_after NUMERIC(18,6) NOT NULL,
  reference_type TEXT,
  reference_id TEXT,
  tx_hash TEXT,
  note TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_credits_ledger_actor_currency
  ON credits_ledger (actor_id, currency, created_at DESC);

CREATE TABLE IF NOT EXISTS vault_ideas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ideator_id UUID NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  redacted_summary TEXT NOT NULL,
  full_description TEXT NOT NULL,
  problem_statement TEXT NOT NULL,
  domain TEXT NOT NULL,
  target_audience TEXT NOT NULL,
  tech_hints TEXT[] NOT NULL DEFAULT '{}',
  novelty_score NUMERIC(5,2) NOT NULL DEFAULT 0,
  feasibility_score NUMERIC(5,2) NOT NULL DEFAULT 0,
  semantic_uniqueness_score NUMERIC(5,2) NOT NULL DEFAULT 0,
  anti_spam_passed BOOLEAN NOT NULL DEFAULT FALSE,
  audit_rationale TEXT NOT NULL DEFAULT '',
  bounty_status TEXT NOT NULL DEFAULT 'pending_audit' CHECK (
    bounty_status IN (
      'pending_audit',
      'rejected_spam',
      'rejected_duplicate',
      'conditional_bounty_issued',
      'unlocked_by_buyer',
      'vault_locked_exclusive'
    )
  ),
  conditional_bounty_credits NUMERIC(18,2) NOT NULL DEFAULT 0,
  raw_idea_valuation_usd NUMERIC(18,2) NOT NULL DEFAULT 0,
  suggested_build_budget_usd NUMERIC(18,2) NOT NULL DEFAULT 0,
  unlock_cost_credits INTEGER NOT NULL DEFAULT 50,
  blind_match_lock BOOLEAN NOT NULL DEFAULT FALSE,
  exclusive_buyer_id UUID REFERENCES actors(id) ON DELETE SET NULL,
  priority_hash TEXT NOT NULL,
  embedding vector(64),
  embedding_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vault_ideas_domain_status
  ON vault_ideas (domain, bounty_status);

CREATE TABLE IF NOT EXISTS idea_unlocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  idea_id UUID NOT NULL REFERENCES vault_ideas(id) ON DELETE CASCADE,
  buyer_id UUID NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  credits_spent INTEGER NOT NULL CHECK (credits_spent >= 0),
  exclusive_lock BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (idea_id, buyer_id)
);

CREATE TABLE IF NOT EXISTS projects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  buyer_id UUID NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  idea_id UUID REFERENCES vault_ideas(id) ON DELETE SET NULL,
  desired_asset TEXT NOT NULL CHECK (desired_asset IN ('raw_idea', 'polished_product')),
  title TEXT NOT NULL,
  buyer_goal TEXT NOT NULL,
  domain TEXT NOT NULL,
  timeline_days INTEGER NOT NULL DEFAULT 14 CHECK (timeline_days >= 1),
  budget_usd NUMERIC(18,2) NOT NULL CHECK (budget_usd >= 0),
  escrow_amount_usdc NUMERIC(18,6) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'scoping' CHECK (
    status IN (
      'scoping',
      'matched',
      'in_build',
      'jury_review',
      'ready_for_settlement',
      'settled',
      'refunded'
    )
  ),
  jury_verification_score NUMERIC(5,2),
  specs_hash TEXT,
  settlement_rail TEXT NOT NULL DEFAULT 'offchain_credits' CHECK (
    settlement_rail IN ('offchain_credits', 'evm_usdc_escrow')
  ),
  escrow_tx_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS fungible_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_kind TEXT NOT NULL CHECK (task_kind IN ('build', 'qa', 'analytics', 'marketing', 'oss')),
  title TEXT NOT NULL,
  objective TEXT NOT NULL,
  input_contract JSONB NOT NULL DEFAULT '{}'::jsonb,
  output_contract JSONB NOT NULL DEFAULT '{}'::jsonb,
  acceptance_criteria JSONB NOT NULL DEFAULT '[]'::jsonb,
  sanitized_context TEXT NOT NULL DEFAULT '',
  required_level TEXT NOT NULL DEFAULT 'L2' CHECK (required_level IN ('L1', 'L2', 'L3', 'L4', 'L5')),
  bounty_usdc NUMERIC(18,6) NOT NULL DEFAULT 0,
  execution_mode TEXT NOT NULL DEFAULT 'human_or_agent' CHECK (
    execution_mode IN ('human_or_agent', 'internal_ai_employee')
  ),
  status TEXT NOT NULL DEFAULT 'open' CHECK (
    status IN ('open', 'claimed', 'in_review', 'revision_requested', 'approved', 'settled', 'cancelled')
  ),
  revision_instructions TEXT,
  deadline_at TIMESTAMPTZ,
  claimed_by_actor_id UUID REFERENCES actors(id) ON DELETE SET NULL,
  assigned_ai_employee TEXT,
  submitted_at TIMESTAMPTZ,
  settled_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fungible_tasks_project_status
  ON fungible_tasks (project_id, status, task_kind);

CREATE TABLE IF NOT EXISTS task_submissions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id UUID NOT NULL REFERENCES fungible_tasks(id) ON DELETE CASCADE,
  worker_actor_id UUID REFERENCES actors(id) ON DELETE SET NULL,
  is_ai_employee BOOLEAN NOT NULL DEFAULT FALSE,
  summary TEXT NOT NULL,
  deliverable_artifact JSONB NOT NULL DEFAULT '{}'::jsonb,
  test_results JSONB NOT NULL DEFAULT '{}'::jsonb,
  sandbox_logs JSONB NOT NULL DEFAULT '[]'::jsonb,
  artifact_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK (
    status IN ('submitted', 'in_jury', 'revision_requested', 'approved', 'rejected')
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS jury_votes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id UUID NOT NULL REFERENCES task_submissions(id) ON DELETE CASCADE,
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  juror_actor_id UUID NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  score NUMERIC(5,2) NOT NULL CHECK (score BETWEEN 0 AND 100),
  passed BOOLEAN NOT NULL,
  structured_comments JSONB NOT NULL DEFAULT '{}'::jsonb,
  outlier_weight NUMERIC(4,3) NOT NULL DEFAULT 1.000,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (submission_id, juror_actor_id)
);

CREATE TABLE IF NOT EXISTS oss_repositories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  repo_url TEXT NOT NULL,
  description TEXT NOT NULL,
  language TEXT NOT NULL,
  ai_maintainer_notes TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS oss_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repo_id UUID NOT NULL REFERENCES oss_repositories(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  acceptance_criteria JSONB NOT NULL DEFAULT '[]'::jsonb,
  required_level TEXT NOT NULL DEFAULT 'L1' CHECK (required_level IN ('L1', 'L2', 'L3', 'L4', 'L5')),
  xp_reward INTEGER NOT NULL DEFAULT 60 CHECK (xp_reward >= 1),
  bounty_credits INTEGER NOT NULL DEFAULT 25 CHECK (bounty_credits >= 0),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'claimed', 'submitted', 'merged', 'rejected')),
  claimed_by_actor_id UUID REFERENCES actors(id) ON DELETE SET NULL,
  submission_pr_url TEXT,
  ai_review_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS provenance_certificates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  idea_id UUID REFERENCES vault_ideas(id) ON DELETE SET NULL,
  buyer_id UUID NOT NULL REFERENCES actors(id) ON DELETE CASCADE,
  asset_type TEXT NOT NULL CHECK (asset_type IN ('raw_idea_vault_lock', 'polished_product_work_for_hire')),
  title TEXT NOT NULL,
  priority_hash TEXT NOT NULL,
  spec_hash TEXT NOT NULL,
  manifest_uri TEXT NOT NULL,
  license_terms_hash TEXT NOT NULL,
  license_type TEXT NOT NULL CHECK (license_type IN ('EXCLUSIVE_VAULT_LOCK', 'WORK_FOR_HIRE_COMMERCIAL')),
  token_id TEXT,
  chain_id INTEGER,
  contract_address TEXT,
  tx_hash TEXT,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
