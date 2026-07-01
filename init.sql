-- Enable pgvector extension
CREATE EXTENSION IF NOT EXISTS vector;

-- Jobs table with embedding column for semantic search
CREATE TABLE IF NOT EXISTS jobs (
    id SERIAL PRIMARY KEY,
    title VARCHAR(255) NOT NULL,
    description TEXT NOT NULL,
    company VARCHAR(255) NOT NULL,
    tags TEXT[] DEFAULT '{}',
    embedding vector(768),  -- nomic-embed-text uses 768 dimensions
    created_at TIMESTAMP DEFAULT NOW()
);

-- HNSW index for fast similarity search (recommended over IVFFlat)
CREATE INDEX IF NOT EXISTS jobs_embedding_idx
    ON jobs USING hnsw (embedding vector_cosine_ops);

-- Candidates table
CREATE TABLE IF NOT EXISTS candidates (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    cv_text TEXT,
    cv_embedding vector(768),
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS matches (
    id SERIAL PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    candidate_id INTEGER NOT NULL REFERENCES candidates(id),
    status VARCHAR(20) NOT NULL DEFAULT 'pending', -- pending | completed | failed
    score INTEGER,
    reasoning TEXT,
    created_at TIMESTAMP DEFAULT NOW(),
    completed_at TIMESTAMP
);