ALTER TABLE vault_ideas
  ALTER COLUMN embedding TYPE vector(128) USING NULL;

UPDATE vault_ideas
  SET embedding_json = NULL
  WHERE embedding IS NULL;
