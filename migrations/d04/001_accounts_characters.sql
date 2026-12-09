CREATE TABLE tecmon.accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    username text NOT NULL CHECK (username ~ '^[A-Za-z0-9_]{3,24}$'),
    username_normalized text NOT NULL UNIQUE CHECK (username_normalized = lower(username)),
    password_hash text NOT NULL,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    password_changed_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE tecmon.auth_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL REFERENCES tecmon.accounts (id),
    token_digest bytea NOT NULL UNIQUE CHECK (octet_length(token_digest) = 32),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    last_seen_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (expires_at > created_at)
);
CREATE INDEX auth_sessions_account_live_idx ON tecmon.auth_sessions (account_id, expires_at) WHERE revoked_at IS NULL;

CREATE TABLE tecmon.characters (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    account_id uuid NOT NULL REFERENCES tecmon.accounts (id),
    slot smallint NOT NULL CHECK (slot BETWEEN 1 AND 3),
    display_name text NOT NULL CHECK (char_length(display_name) BETWEEN 3 AND 20),
    appearance_version smallint NOT NULL DEFAULT 1 CHECK (appearance_version > 0),
    appearance jsonb NOT NULL CHECK (jsonb_typeof(appearance) = 'object'),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    UNIQUE (account_id, slot)
);

CREATE TABLE tecmon.character_state (
    character_id uuid PRIMARY KEY REFERENCES tecmon.characters (id),
    map_id text NOT NULL,
    map_version integer NOT NULL CHECK (map_version > 0),
    position_x double precision NOT NULL CHECK (position_x BETWEEN 0 AND 10000),
    position_y double precision NOT NULL CHECK (position_y BETWEEN 0 AND 10000),
    direction text NOT NULL CHECK (direction IN ('north', 'south', 'east', 'west')),
    can_run boolean NOT NULL DEFAULT false,
    checkpoint_revision bigint NOT NULL DEFAULT 0 CHECK (checkpoint_revision >= 0),
    control_generation bigint NOT NULL DEFAULT 0 CHECK (control_generation >= 0),
    control_id uuid UNIQUE,
    last_operation uuid,
    saved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

REVOKE ALL ON SCHEMA tecmon FROM PUBLIC;
GRANT USAGE ON SCHEMA tecmon TO tecmon_d04_runtime, tecmon_d04_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA tecmon TO tecmon_d04_backup;
GRANT SELECT, INSERT, UPDATE ON tecmon.accounts, tecmon.characters, tecmon.character_state TO tecmon_d04_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON tecmon.auth_sessions TO tecmon_d04_runtime;
GRANT SELECT ON tecmon.schema_migrations TO tecmon_d04_runtime;
