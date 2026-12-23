package worker

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/jacktea/DocFabric/backend/internal/ai"
	"github.com/jacktea/DocFabric/backend/internal/search"
)

const (
	chunkEmbeddingBatchSize = 32
	chunkMeiliBatchSize     = 256
	chunkRetryLease         = 5 * time.Minute
)

type chunkKeyLockEntry struct {
	mu   sync.Mutex
	refs int
}

// ChunkKeyLocker serializes concurrent chunk projection/retry updates per entity.
type ChunkKeyLocker struct {
	mu      sync.Mutex
	entries map[string]*chunkKeyLockEntry
}

// NewChunkKeyLocker constructs a shared per-entity locker for Outbox and Retry loops.
func NewChunkKeyLocker() *ChunkKeyLocker {
	return &ChunkKeyLocker{entries: make(map[string]*chunkKeyLockEntry)}
}

func (l *ChunkKeyLocker) lock(key string) func() {
	l.mu.Lock()
	if l.entries == nil {
		l.entries = make(map[string]*chunkKeyLockEntry)
	}
	entry := l.entries[key]
	if entry == nil {
		entry = &chunkKeyLockEntry{}
		l.entries[key] = entry
	}
	entry.refs++
	l.mu.Unlock()

	entry.mu.Lock()
	return func() {
		entry.mu.Unlock()
		l.mu.Lock()
		entry.refs--
		if entry.refs <= 0 {
			delete(l.entries, key)
		}
		l.mu.Unlock()
	}
}

// ChunkProjectionConfig configures chunk vector projection and retry behavior.
type ChunkProjectionConfig struct {
	EnvAI           ai.EnvConfig
	SecretKey       []byte
	Client          *ai.Client
	Usage           ai.UsageWriter
	Locker          *ChunkKeyLocker
	RetryBackoff    time.Duration
	MaxAttempts     int
	PollInterval    time.Duration
	QuietWindow     time.Duration
	QuietWindowZero bool
	MaxDelay        time.Duration
	BatchSize       int
	Logger          *slog.Logger
}

func resolveChunkDelaySettings(cfg ChunkProjectionConfig) (quietWindow, maxDelay time.Duration, batchSize int) {
	if cfg.QuietWindowZero {
		quietWindow = 0
	} else if cfg.QuietWindow > 0 {
		quietWindow = cfg.QuietWindow
	} else {
		quietWindow = DefaultChunkQuietWindow
	}

	if cfg.MaxDelay > 0 {
		maxDelay = max(cfg.MaxDelay, quietWindow)
	} else if cfg.QuietWindowZero {
		maxDelay = 0
	} else {
		maxDelay = max(DefaultChunkMaxDelay, quietWindow)
	}

	batchSize = cfg.BatchSize
	if batchSize <= 0 {
		batchSize = DefaultChunkBatchSize
	}
	return quietWindow, maxDelay, batchSize
}

func resolveChunkRuntime(pool *pgxpool.Pool, cfg ChunkProjectionConfig) (*ai.Client, ai.UsageWriter, *slog.Logger, time.Duration, int, time.Duration) {
	client := cfg.Client
	if client == nil {
		client = ai.NewClient(cfg.EnvAI)
	}
	usageWriter := cfg.Usage
	if usageWriter == nil && pool != nil {
		usageWriter = ai.NewPostgresUsageWriter(pool)
	}
	logger := cfg.Logger
	if logger == nil {
		logger = slog.Default()
	}
	retryBase := cfg.RetryBackoff
	if retryBase <= 0 {
		retryBase = DefaultRetryBackoff
	}
	maxAttempts := cfg.MaxAttempts
	if maxAttempts <= 0 {
		maxAttempts = DefaultMaxAttempts
	}
	pollInterval := cfg.PollInterval
	if pollInterval <= 0 {
		pollInterval = DefaultPollInterval
	}
	return client, usageWriter, logger, retryBase, maxAttempts, pollInterval
}

// ResolvedOrgEmbedding holds the resolved Embedding configuration for an organization.
type ResolvedOrgEmbedding struct {
	Configured bool
	Endpoint   ai.ResolvedEndpoint
	ModelKey   string
	Embedder   string
}

type storedOrgEmbeddingSlot struct {
	ProviderType string `json:"providerType"`
	BaseURL      string `json:"baseUrl"`
	Model        string `json:"model"`
	Dimensions   int    `json:"dimensions"`
}

// ResolveOrgEmbedding resolves the active Embedding capability for orgID.
// When AI is disabled or Embedding is unconfigured, Configured is false and err is nil.
func ResolveOrgEmbedding(ctx context.Context, db aiDB, orgID string, envAI ai.EnvConfig, secretKey []byte) (ResolvedOrgEmbedding, error) {
	var orgEnabled bool
	var embedRaw, embedKeyEnc []byte
	err := db.QueryRow(ctx, `
		SELECT enabled, embedding_config, embedding_api_key_encrypted
		FROM organization_ai_settings
		WHERE organization_id = $1`, orgID,
	).Scan(&orgEnabled, &embedRaw, &embedKeyEnc)
	if errors.Is(err, pgx.ErrNoRows) {
		return ResolvedOrgEmbedding{Configured: false}, nil
	}
	if err != nil {
		return ResolvedOrgEmbedding{}, err
	}
	if !orgEnabled {
		return ResolvedOrgEmbedding{Configured: false}, nil
	}

	orgCfg := ai.OrganizationConfig{Enabled: true}
	if len(embedRaw) > 2 && string(embedRaw) != "{}" && string(embedRaw) != "null" {
		var slot storedOrgEmbeddingSlot
		if json.Unmarshal(embedRaw, &slot) == nil && slot.BaseURL != "" && slot.Model != "" && slot.Dimensions > 0 {
			apiKey := ""
			if len(embedKeyEnc) > 0 {
				if len(secretKey) != 32 {
					return ResolvedOrgEmbedding{}, errors.New("worker missing secret key to decrypt organization embedding API key")
				}
				decrypted, decErr := ai.OpenSecret(secretKey, string(embedKeyEnc))
				if decErr != nil {
					return ResolvedOrgEmbedding{}, fmt.Errorf("decrypt organization embedding API key: %w", decErr)
				}
				apiKey = decrypted
			}
			orgCfg.Embedding = &ai.SlotConfig{
				ProviderType: slot.ProviderType,
				BaseURL:      slot.BaseURL,
				Model:        slot.Model,
				APIKey:       apiKey,
				Dimensions:   slot.Dimensions,
			}
		}
	}

	ep, epErr := ai.ResolveCapability(orgCfg, envAI, ai.CapabilityEmbedding, false)
	if errors.Is(epErr, ai.ErrOrganizationDisabled) || errors.Is(epErr, ai.ErrProviderUnconfigured) {
		return ResolvedOrgEmbedding{Configured: false}, nil
	}
	if epErr != nil || ep.Source == ai.SourceUnconfigured || ep.BaseURL == "" || ep.Model == "" || ep.Dimensions <= 0 {
		return ResolvedOrgEmbedding{Configured: false}, nil
	}
	if _, ssrfErr := ai.ValidateEndpointURLSSRF(ep.BaseURL, envAI.AllowLoopback, envAI.AllowPrivate); ssrfErr != nil {
		return ResolvedOrgEmbedding{}, fmt.Errorf("embedding endpoint rejected by SSRF policy: %w", ssrfErr)
	}
	embedder, err := search.ChunkEmbedderName(ep.Dimensions)
	if err != nil {
		return ResolvedOrgEmbedding{}, err
	}
	modelKey := search.EmbeddingModelKey(ep.BaseURL, ep.Model, ep.Dimensions)
	return ResolvedOrgEmbedding{
		Configured: true,
		Endpoint:   ep,
		ModelKey:   modelKey,
		Embedder:   embedder,
	}, nil
}

type chunkEmbedInput struct {
	contentHash string
	text        string
}

func resolveVectorsWithCache(
	ctx context.Context,
	pool *pgxpool.Pool,
	client *ai.Client,
	usageWriter ai.UsageWriter,
	orgID string,
	projectID *string,
	siteID *string,
	resolved ResolvedOrgEmbedding,
	items []chunkEmbedInput,
) (map[string][]float32, error) {
	vectors := make(map[string][]float32)
	if len(items) == 0 {
		return vectors, nil
	}

	uniqueTexts := make(map[string]string, len(items))
	hashes := make([]string, 0, len(items))
	for _, item := range items {
		if _, exists := uniqueTexts[item.contentHash]; !exists {
			uniqueTexts[item.contentHash] = item.text
			hashes = append(hashes, item.contentHash)
		}
	}
	sort.Strings(hashes)

	rows, err := pool.Query(ctx, `
		SELECT content_hash, vector
		FROM ai_chunk_embedding_cache
		WHERE organization_id = $1
		  AND embedding_model_key = $2
		  AND content_hash = ANY($3)
		  AND dimensions = $4`,
		orgID, resolved.ModelKey, hashes, resolved.Endpoint.Dimensions,
	)
	if err != nil {
		return nil, fmt.Errorf("query chunk embedding cache: %w", err)
	}
	var hitHashes []string
	for rows.Next() {
		var h string
		var vec []float32
		if e := rows.Scan(&h, &vec); e != nil {
			rows.Close()
			return nil, fmt.Errorf("scan chunk embedding cache: %w", e)
		}
		if len(vec) == resolved.Endpoint.Dimensions {
			vectors[h] = vec
			hitHashes = append(hitHashes, h)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()

	if len(hitHashes) > 0 {
		_, _ = pool.Exec(ctx, `
			UPDATE ai_chunk_embedding_cache
			SET last_used_at = clock_timestamp()
			WHERE organization_id = $1
			  AND embedding_model_key = $2
			  AND content_hash = ANY($3)`,
			orgID, resolved.ModelKey, hitHashes,
		)
	}

	var misses []string
	for _, h := range hashes {
		if _, ok := vectors[h]; !ok {
			misses = append(misses, h)
		}
	}
	if len(misses) == 0 {
		return vectors, nil
	}

	for start := 0; start < len(misses); start += chunkEmbeddingBatchSize {
		end := min(start+chunkEmbeddingBatchSize, len(misses))
		batchHashes := misses[start:end]
		inputs := make([]string, len(batchHashes))
		for i, h := range batchHashes {
			inputs[i] = uniqueTexts[h]
		}

		started := time.Now()
		res, embErr := client.CreateEmbeddings(ctx, resolved.Endpoint, ai.EmbeddingRequest{Inputs: inputs})
		latencyMs := int(time.Since(started).Milliseconds())
		if embErr != nil {
			errCode := "EMBEDDING_FAILED"
			var upErr *ai.UpstreamError
			if errors.As(embErr, &upErr) && upErr.DiagnosticCode != "" {
				errCode = upErr.DiagnosticCode
			}
			ai.RecordBestEffort(ctx, usageWriter, ai.UsageEvent{
				OrganizationID: orgID,
				ProjectID:      projectID,
				SiteID:         siteID,
				Feature:        "chunk_embedding",
				Model:          resolved.Endpoint.Model,
				LatencyMs:      latencyMs,
				Status:         ai.UsageStatusFailed,
				ErrorCode:      &errCode,
			})
			return nil, fmt.Errorf("create chunk embeddings: %w", embErr)
		}

		modelName := res.Model
		if strings.TrimSpace(modelName) == "" {
			modelName = resolved.Endpoint.Model
		}
		ai.RecordBestEffort(ctx, usageWriter, ai.UsageEvent{
			OrganizationID: orgID,
			ProjectID:      projectID,
			SiteID:         siteID,
			Feature:        "chunk_embedding",
			Model:          modelName,
			PromptTokens:   res.Usage.PromptTokens,
			LatencyMs:      latencyMs,
			Status:         ai.UsageStatusSucceeded,
		})

		if len(res.Embeddings) != len(batchHashes) {
			return nil, fmt.Errorf("embedding response count %d does not match input batch %d", len(res.Embeddings), len(batchHashes))
		}
		cacheBatch := &pgx.Batch{}
		for i, h := range batchHashes {
			vec := res.Embeddings[i]
			if len(vec) != resolved.Endpoint.Dimensions {
				return nil, fmt.Errorf("embedding vector dimensions %d do not match configured %d", len(vec), resolved.Endpoint.Dimensions)
			}
			vectors[h] = vec
			cacheBatch.Queue(`
				INSERT INTO ai_chunk_embedding_cache (
					organization_id, embedding_model_key, content_hash, dimensions, vector
				) VALUES ($1, $2, $3, $4, $5)
				ON CONFLICT (organization_id, embedding_model_key, content_hash)
				DO UPDATE SET dimensions = EXCLUDED.dimensions,
				              vector = EXCLUDED.vector,
				              last_used_at = clock_timestamp()`,
				orgID, resolved.ModelKey, h, resolved.Endpoint.Dimensions, vec)
		}
		if err := pool.SendBatch(ctx, cacheBatch).Close(); err != nil {
			return nil, fmt.Errorf("upsert chunk embedding cache: %w", err)
		}
	}

	return vectors, nil
}

func attachAdminChunkVectors(
	ctx context.Context,
	pool *pgxpool.Pool,
	client *ai.Client,
	usageWriter ai.UsageWriter,
	orgID, projectID string,
	resolved ResolvedOrgEmbedding,
	chunks []search.AdminChunkDocument,
) error {
	if len(chunks) == 0 {
		return nil
	}
	inputs := make([]chunkEmbedInput, len(chunks))
	for i, c := range chunks {
		inputs[i] = chunkEmbedInput{
			contentHash: c.ContentHash,
			text:        search.ChunkEmbeddingInput(c.Title, c.HeadingPath, c.BodyText),
		}
	}
	vecs, err := resolveVectorsWithCache(ctx, pool, client, usageWriter, orgID, &projectID, nil, resolved, inputs)
	if err != nil {
		return err
	}
	for i := range chunks {
		chunks[i].Vectors = map[string][]float32{
			resolved.Embedder: vecs[chunks[i].ContentHash],
		}
	}
	return nil
}

func attachReaderChunkVectors(
	ctx context.Context,
	pool *pgxpool.Pool,
	client *ai.Client,
	usageWriter ai.UsageWriter,
	orgID, projectID, siteID string,
	resolved ResolvedOrgEmbedding,
	chunks []search.ReaderChunkDocument,
) error {
	if len(chunks) == 0 {
		return nil
	}
	inputs := make([]chunkEmbedInput, len(chunks))
	for i, c := range chunks {
		inputs[i] = chunkEmbedInput{
			contentHash: c.ContentHash,
			text:        search.ChunkEmbeddingInput(c.Title, c.HeadingPath, c.BodyText),
		}
	}
	vecs, err := resolveVectorsWithCache(ctx, pool, client, usageWriter, orgID, &projectID, &siteID, resolved, inputs)
	if err != nil {
		return err
	}
	for i := range chunks {
		chunks[i].Vectors = map[string][]float32{
			resolved.Embedder: vecs[chunks[i].ContentHash],
		}
	}
	return nil
}

func upsertAdminChunksInBatches(ctx context.Context, engine *search.Meili, chunks []search.AdminChunkDocument) error {
	for start := 0; start < len(chunks); start += chunkMeiliBatchSize {
		end := min(start+chunkMeiliBatchSize, len(chunks))
		if err := engine.AddAdminChunks(ctx, chunks[start:end]); err != nil {
			return err
		}
	}
	return nil
}

func upsertReaderChunksInBatches(ctx context.Context, engine *search.Meili, chunks []search.ReaderChunkDocument) error {
	for start := 0; start < len(chunks); start += chunkMeiliBatchSize {
		end := min(start+chunkMeiliBatchSize, len(chunks))
		if err := engine.AddReaderChunks(ctx, chunks[start:end]); err != nil {
			return err
		}
	}
	return nil
}

// AdminChunkProjectionHandler projects admin chunk vectors on admitted admin Core events.
// When Embedding is unconfigured for the owning organization, it returns nil without
// contacting Embedding or Meilisearch so P4 keyword search and editing stay unblocked.
func AdminChunkProjectionHandler(pool *pgxpool.Pool, engine *search.Meili, cfg ChunkProjectionConfig) Handler {
	client, usageWriter, logger, _, _, _ := resolveChunkRuntime(pool, cfg)
	locker := cfg.Locker
	if locker == nil {
		locker = NewChunkKeyLocker()
	}
	return func(ctx context.Context, event Event) error {
		envelope, err := search.ParseChange(event.ID, event.Type, event.ProjectID, event.AggregateID, event.Payload)
		if err != nil {
			return err
		}
		rule, classified := search.ClassifyAdmin(envelope.Target.Kind)
		if !classified {
			return fmt.Errorf("no admin classification for Core event kind %q", envelope.Target.Kind)
		}
		if rule.Role != search.RoleTrigger || !search.AdmittedTrigger(envelope.Target.Kind, envelope.Operation) {
			return nil
		}
		unlock := locker.lock(fmt.Sprintf("admin:%s:%s:%s", envelope.ProjectID, envelope.Target.Kind, envelope.Target.ID))
		defer unlock()

		var done bool
		if err := pool.QueryRow(ctx,
			`SELECT EXISTS(SELECT 1 FROM ai_chunk_projection_inbox WHERE consumer=$1 AND event_id=$2 AND processed_at IS NOT NULL)`,
			search.AdminChunkConsumer, event.ID,
		).Scan(&done); err != nil {
			return err
		}
		if done {
			return nil
		}

		var orgID string
		err = pool.QueryRow(ctx, `SELECT organization_id FROM projects WHERE id = $1`, envelope.ProjectID).Scan(&orgID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}

		resolved, err := ResolveOrgEmbedding(ctx, pool, orgID, cfg.EnvAI, cfg.SecretKey)
		if err != nil {
			return err
		}
		if !resolved.Configured {
			logger.Debug("admin chunk projection skipped (embedding unconfigured)",
				"id", event.ID, "project_id", envelope.ProjectID)
			return nil
		}

		chunks, missingKind, missingFamilies, missingVariants, err := search.LoadAdminTargetChunks(ctx, pool, envelope, resolved.ModelKey, search.ChunkOptions{})
		if err != nil {
			return err
		}
		if len(chunks) == 0 && len(missingFamilies) == 0 && len(missingVariants) == 0 {
			_, _ = pool.Exec(ctx, `
				INSERT INTO ai_chunk_projection_inbox(consumer, event_id, project_id, processed_at)
				VALUES ($1, $2, $3, clock_timestamp())
				ON CONFLICT (consumer, event_id)
				DO UPDATE SET processed_at = clock_timestamp(), last_error = NULL`,
				search.AdminChunkConsumer, event.ID, envelope.ProjectID,
			)
			return nil
		}

		if len(chunks) > 0 {
			if err := attachAdminChunkVectors(ctx, pool, client, usageWriter, orgID, envelope.ProjectID, resolved, chunks); err != nil {
				return err
			}
			if err := reconcileAdminChunksInMeili(ctx, engine, envelope.ProjectID, chunks); err != nil {
				return err
			}
		}

		for _, variant := range missingVariants {
			if err := engine.DeleteAdminChunkVariant(ctx, envelope.ProjectID, missingKind, variant.DocumentID, variant.Locale); err != nil {
				return err
			}
		}
		for _, entityID := range missingFamilies {
			if err := engine.DeleteAdminChunkFamily(ctx, envelope.ProjectID, missingKind, entityID); err != nil {
				return err
			}
		}

		if _, err := pool.Exec(ctx, `
			INSERT INTO ai_chunk_projection_inbox(consumer, event_id, project_id, processed_at)
			VALUES ($1, $2, $3, clock_timestamp())
			ON CONFLICT (consumer, event_id)
			DO UPDATE SET processed_at = clock_timestamp(), last_error = NULL`,
			search.AdminChunkConsumer, event.ID, envelope.ProjectID,
		); err != nil {
			return err
		}

		logger.Info("admin chunk projection updated",
			"id", event.ID, "project_id", envelope.ProjectID,
			"chunks", len(chunks), "removed_families", len(missingFamilies), "removed_variants", len(missingVariants))
		return nil
	}
}

// ReaderChunkProjectionHandler projects reader chunk vectors on admitted activation/rollback/deactivation events.
// When Embedding is unconfigured for the owning organization, it returns nil gracefully.
func ReaderChunkProjectionHandler(pool *pgxpool.Pool, engine *search.Meili, cfg ChunkProjectionConfig) Handler {
	client, usageWriter, logger, _, _, _ := resolveChunkRuntime(pool, cfg)
	locker := cfg.Locker
	if locker == nil {
		locker = NewChunkKeyLocker()
	}
	return func(ctx context.Context, event Event) error {
		envelope, err := search.ParseChange(event.ID, event.Type, event.ProjectID, event.AggregateID, event.Payload)
		if err != nil {
			return err
		}
		rule, classified := search.ClassifyReader(envelope.Target.Kind)
		if !classified {
			return fmt.Errorf("no reader classification for Core event kind %q", envelope.Target.Kind)
		}
		if rule.Role != search.RoleTrigger || !search.AdmittedReaderTrigger(envelope.Target.Kind, envelope.Operation) {
			return nil
		}
		unlock := locker.lock("reader:" + envelope.ProjectID)
		defer unlock()

		var done bool
		if err := pool.QueryRow(ctx,
			`SELECT EXISTS(SELECT 1 FROM ai_chunk_projection_inbox WHERE consumer=$1 AND event_id=$2 AND processed_at IS NOT NULL)`,
			search.ReaderChunkConsumer, event.ID,
		).Scan(&done); err != nil {
			return err
		}
		if done {
			return nil
		}

		siteID, projectID, err := search.ResolveReaderSite(ctx, pool, envelope)
		if err != nil {
			return err
		}
		var orgID string
		err = pool.QueryRow(ctx, `SELECT organization_id FROM sites WHERE id = $1`, siteID).Scan(&orgID)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil
		}
		if err != nil {
			return err
		}

		resolved, err := ResolveOrgEmbedding(ctx, pool, orgID, cfg.EnvAI, cfg.SecretKey)
		if err != nil {
			return err
		}
		if !resolved.Configured {
			logger.Debug("reader chunk projection skipped (embedding unconfigured)",
				"id", event.ID, "site_id", siteID)
			return nil
		}

		serving, err := search.LoadServingPublication(ctx, pool, siteID)
		if err != nil {
			return err
		}
		var chunkCount int
		if serving == nil {
			if err := engine.DeleteReaderChunkSiteFamily(ctx, siteID); err != nil {
				return err
			}
		} else {
			chunks, err := search.BuildReaderChunksForServing(ctx, pool, siteID, serving, resolved.ModelKey, search.ChunkOptions{})
			if err != nil {
				return err
			}
			if err := attachReaderChunkVectors(ctx, pool, client, usageWriter, orgID, projectID, siteID, resolved, chunks); err != nil {
				return err
			}
			if err := engine.EnsureReaderChunkIndex(ctx); err != nil {
				return fmt.Errorf("ensure reader chunk index: %w", err)
			}
			if err := upsertReaderChunksInBatches(ctx, engine, chunks); err != nil {
				return err
			}
			if err := engine.DeleteReaderChunkOtherPublications(ctx, siteID, serving.PublicationID); err != nil {
				return err
			}
			chunkCount = len(chunks)
		}

		if _, err := pool.Exec(ctx, `
			INSERT INTO ai_chunk_projection_inbox(consumer, event_id, project_id, processed_at)
			VALUES ($1, $2, $3, clock_timestamp())
			ON CONFLICT (consumer, event_id)
			DO UPDATE SET processed_at = clock_timestamp(), last_error = NULL`,
			search.ReaderChunkConsumer, event.ID, envelope.ProjectID,
		); err != nil {
			return err
		}

		logger.Info("reader chunk projection updated",
			"id", event.ID, "site_id", siteID, "chunks", chunkCount, "serving", serving != nil)
		return nil
	}
}

// NonBlockingChunkConsumer wraps a chunk projection handler so transient Embedding
// or chunk-index failures record a retry entry in ai_chunk_projection_inbox without
// blocking P4 search projection or Publication builds on outbox_events.
func NonBlockingChunkConsumer(pool *pgxpool.Pool, consumer string, cfg ChunkProjectionConfig, inner Handler) Handler {
	_, _, logger, retryBase, _, _ := resolveChunkRuntime(pool, cfg)
	return func(ctx context.Context, event Event) error {
		if inner == nil {
			return nil
		}
		if err := inner(ctx, event); err != nil {
			// Invalid event identity/vocabulary still fails honestly if it gets here,
			// though admin/reader handlers already reject unknown kinds on outbox_events.
			if pool == nil {
				return nil
			}
			var prevAttempts int
			if scanErr := pool.QueryRow(ctx,
				`SELECT attempts FROM ai_chunk_projection_inbox WHERE consumer=$1 AND event_id=$2`,
				consumer, event.ID,
			).Scan(&prevAttempts); scanErr != nil && !errors.Is(scanErr, pgx.ErrNoRows) {
				// A missing row legitimately means first attempt; a real read failure
				// must not silently reset the exponential backoff to the shortest step.
				logger.Warn("chunk projection retry lookup failed; using first-attempt backoff",
					"consumer", consumer, "event_id", event.ID, "error", scanErr.Error())
			}
			backoff := NextBackoff(retryBase, prevAttempts+1)
			_, dbErr := pool.Exec(ctx, `
				INSERT INTO ai_chunk_projection_inbox(consumer, event_id, project_id, attempts, last_error, available_at, processed_at)
				VALUES ($1, $2, $3, 1, $4, clock_timestamp() + ($5::bigint * interval '1 microsecond'), NULL)
				ON CONFLICT (consumer, event_id)
				DO UPDATE SET attempts = ai_chunk_projection_inbox.attempts + 1,
				              last_error = EXCLUDED.last_error,
				              available_at = clock_timestamp() + ($5::bigint * interval '1 microsecond'),
				              processed_at = NULL`,
				consumer, event.ID, event.ProjectID, errorMessage(err), backoff.Microseconds(),
			)
			if dbErr != nil {
				logger.Error("failed to record deferred chunk projection retry",
					"consumer", consumer, "event_id", event.ID, "error", dbErr.Error(), "cause", err.Error())
				return fmt.Errorf("record deferred chunk projection retry: %w", dbErr)
			}
			logger.Warn("chunk projection deferred for retry without blocking outbox",
				"consumer", consumer, "event_id", event.ID, "attempt", prevAttempts+1, "error", err.Error())
			return nil
		}
		return nil
	}
}

// RunChunkProjectionRetry periodically retries deferred rows in ai_chunk_projection_inbox
// where processed_at IS NULL and attempts < maxAttempts.
func RunChunkProjectionRetry(ctx context.Context, pool *pgxpool.Pool, engine *search.Meili, cfg ChunkProjectionConfig) {
	if pool == nil || engine == nil {
		return
	}
	if cfg.Locker == nil {
		cfg.Locker = NewChunkKeyLocker()
	}
	_, _, logger, retryBase, maxAttempts, pollInterval := resolveChunkRuntime(pool, cfg)
	adminHandler := AdminChunkProjectionHandler(pool, engine, cfg)
	readerHandler := ReaderChunkProjectionHandler(pool, engine, cfg)

	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			ProcessDueChunkRetries(ctx, pool, adminHandler, readerHandler, retryBase, maxAttempts, logger)
		}
	}
}

// ProcessDueChunkRetries claims due deferred chunk inbox entries inside a short
// FOR UPDATE SKIP LOCKED transaction (bumping lease available_at + attempts),
// commits, and runs each handler outside any open database transaction.
func ProcessDueChunkRetries(
	ctx context.Context,
	pool *pgxpool.Pool,
	adminHandler, readerHandler Handler,
	retryBase time.Duration,
	maxAttempts int,
	logger *slog.Logger,
) int {
	if pool == nil {
		return 0
	}
	claimTx, err := pool.Begin(ctx)
	if err != nil {
		logger.Warn("chunk projection retry claim begin failed", "error", err.Error())
		return 0
	}
	rows, err := claimTx.Query(ctx, `
		SELECT i.consumer, i.event_id, i.attempts,
		       o.project_id, o.event_type, o.aggregate_id, o.payload
		FROM ai_chunk_projection_inbox i
		JOIN outbox_events o ON o.id = i.event_id
		WHERE i.processed_at IS NULL
		  AND i.available_at <= clock_timestamp()
		  AND i.attempts < $1
		ORDER BY i.available_at ASC, i.event_id ASC
		LIMIT 16
		FOR UPDATE OF i SKIP LOCKED`, maxAttempts)
	if err != nil {
		_ = claimTx.Rollback(ctx)
		logger.Warn("chunk projection retry query failed", "error", err.Error())
		return 0
	}
	type retryItem struct {
		consumer string
		attempts int
		event    Event
	}
	var items []retryItem
	for rows.Next() {
		var it retryItem
		if scanErr := rows.Scan(&it.consumer, &it.event.ID, &it.attempts,
			&it.event.ProjectID, &it.event.Type, &it.event.AggregateID, &it.event.Payload); scanErr != nil {
			logger.Warn("chunk projection retry row scan failed", "error", scanErr.Error())
			rows.Close()
			_ = claimTx.Rollback(ctx)
			return 0
		}
		items = append(items, it)
	}
	rowsErr := rows.Err()
	rows.Close()
	if rowsErr != nil {
		_ = claimTx.Rollback(ctx)
		logger.Warn("chunk projection retry rows iteration failed", "error", rowsErr.Error())
		return 0
	}
	for i := range items {
		items[i].attempts++
		if _, err := claimTx.Exec(ctx, `
			UPDATE ai_chunk_projection_inbox
			SET available_at = clock_timestamp() + ($3::bigint * interval '1 microsecond'),
			    attempts = attempts + 1
			WHERE consumer = $1 AND event_id = $2 AND processed_at IS NULL`,
			items[i].consumer, items[i].event.ID, chunkRetryLease.Microseconds(),
		); err != nil {
			_ = claimTx.Rollback(ctx)
			logger.Warn("chunk projection retry lease update failed", "error", err.Error())
			return 0
		}
	}
	if err := claimTx.Commit(ctx); err != nil {
		_ = claimTx.Rollback(ctx)
		logger.Warn("chunk projection retry claim commit failed", "error", err.Error())
		return 0
	}

	releaseLease := func(it retryItem) {
		relCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		_, _ = pool.Exec(relCtx, `
			UPDATE ai_chunk_projection_inbox
			SET available_at = clock_timestamp(),
			    attempts = GREATEST(attempts - 1, 0)
			WHERE consumer = $1 AND event_id = $2 AND attempts = $3 AND processed_at IS NULL`,
			it.consumer, it.event.ID, it.attempts,
		)
	}

	processed := 0
	for i, it := range items {
		if ctx.Err() != nil {
			for _, rem := range items[i:] {
				releaseLease(rem)
			}
			break
		}
		var handler Handler
		switch it.consumer {
		case search.AdminChunkConsumer:
			handler = adminHandler
		case search.ReaderChunkConsumer:
			handler = readerHandler
		default:
			continue
		}
		if err := handler(ctx, it.event); err != nil {
			if ctx.Err() != nil {
				for _, rem := range items[i:] {
					releaseLease(rem)
				}
				break
			}
			backoff := NextBackoff(retryBase, it.attempts)
			tag, dbErr := pool.Exec(context.WithoutCancel(ctx), `
				UPDATE ai_chunk_projection_inbox
				SET last_error = $3,
				    available_at = clock_timestamp() + ($4::bigint * interval '1 microsecond')
				WHERE consumer = $1 AND event_id = $2 AND attempts = $5 AND processed_at IS NULL`,
				it.consumer, it.event.ID, errorMessage(err), backoff.Microseconds(), it.attempts,
			)
			if dbErr != nil {
				logger.Error("chunk projection retry bookkeeping failed",
					"consumer", it.consumer, "event_id", it.event.ID,
					"attempt", it.attempts, "error", dbErr.Error(), "cause", err.Error())
			} else if tag.RowsAffected() == 0 {
				logger.Warn("chunk projection retry fenced after lease takeover",
					"consumer", it.consumer, "event_id", it.event.ID, "attempt", it.attempts)
			}
			continue
		}
		if _, dbErr := pool.Exec(context.WithoutCancel(ctx), `
			UPDATE ai_chunk_projection_inbox
			SET processed_at = clock_timestamp(), last_error = NULL
			WHERE consumer = $1 AND event_id = $2 AND attempts = $3 AND processed_at IS NULL`,
			it.consumer, it.event.ID, it.attempts,
		); dbErr != nil {
			logger.Warn("chunk projection mark processed failed",
				"consumer", it.consumer, "event_id", it.event.ID, "error", dbErr.Error())
		}
		processed++
	}
	return processed
}

// ReconcileAdminProjectChunks idempotently rebuilds one Project's docfabric_admin_chunks_v1 slice.
// If Embedding is unconfigured for the owning organization, any stale chunks for that project
// are removed and skipped=true is returned with nil error.
func ReconcileAdminProjectChunks(ctx context.Context, pool *pgxpool.Pool, engine *search.Meili, cfg ChunkProjectionConfig, projectID string) (written []string, deleted []string, skipped bool, err error) {
	client, usageWriter, _, _, _, _ := resolveChunkRuntime(pool, cfg)
	var orgID string
	if err = pool.QueryRow(ctx, `SELECT organization_id FROM projects WHERE id = $1`, projectID).Scan(&orgID); err != nil {
		return nil, nil, false, fmt.Errorf("lookup project organization: %w", err)
	}
	resolved, err := ResolveOrgEmbedding(ctx, pool, orgID, cfg.EnvAI, cfg.SecretKey)
	if err != nil {
		return nil, nil, false, err
	}
	indexed, err := engine.ListAdminChunkProjectKeys(ctx, projectID, true)
	if err != nil {
		return nil, nil, false, err
	}
	if !resolved.Configured {
		indexIDs := make([]string, 0, len(indexed))
		for chunkKey, indexID := range indexed {
			indexIDs = append(indexIDs, indexID)
			deleted = append(deleted, chunkKey)
		}
		if err = engine.DeleteAdminChunks(ctx, indexIDs); err != nil {
			return nil, nil, true, err
		}
		sort.Strings(deleted)
		return nil, deleted, true, nil
	}

	if err = engine.EnsureAdminChunkIndex(ctx); err != nil {
		return nil, nil, false, fmt.Errorf("ensure admin chunk index: %w", err)
	}
	chunks, err := search.LoadAdminProjectChunks(ctx, pool, projectID, resolved.ModelKey, search.ChunkOptions{})
	if err != nil {
		return nil, nil, false, err
	}
	if err = attachAdminChunkVectors(ctx, pool, client, usageWriter, orgID, projectID, resolved, chunks); err != nil {
		return nil, nil, false, err
	}
	if err = upsertAdminChunksInBatches(ctx, engine, chunks); err != nil {
		return nil, nil, false, err
	}
	truth := make(map[string]bool, len(chunks))
	for _, c := range chunks {
		truth[c.ChunkKey] = true
		written = append(written, c.ChunkKey)
	}
	var stale []string
	for chunkKey, indexID := range indexed {
		if !truth[chunkKey] {
			stale = append(stale, indexID)
			deleted = append(deleted, chunkKey)
		}
	}
	if err = engine.DeleteAdminChunks(ctx, stale); err != nil {
		return nil, nil, false, err
	}
	sort.Strings(deleted)
	return written, deleted, false, nil
}

// ReconcileReaderSiteChunks idempotently rebuilds one Site's docfabric_reader_chunks_v1 slice
// from its exact current serving Publication. If Embedding is unconfigured or the Site is inactive,
// stale chunks for that Site are removed cleanly.
func ReconcileReaderSiteChunks(ctx context.Context, pool *pgxpool.Pool, engine *search.Meili, cfg ChunkProjectionConfig, siteID string) (publicationID string, written []string, deleted []string, skipped bool, err error) {
	client, usageWriter, _, _, _, _ := resolveChunkRuntime(pool, cfg)
	var orgID, projectID string
	if err = pool.QueryRow(ctx, `SELECT organization_id, project_id FROM sites WHERE id = $1`, siteID).Scan(&orgID, &projectID); err != nil {
		return "", nil, nil, false, fmt.Errorf("lookup site organization: %w", err)
	}
	resolved, err := ResolveOrgEmbedding(ctx, pool, orgID, cfg.EnvAI, cfg.SecretKey)
	if err != nil {
		return "", nil, nil, false, err
	}
	indexed, err := engine.ListReaderChunkSiteKeys(ctx, siteID, true)
	if err != nil {
		return "", nil, nil, false, err
	}
	if !resolved.Configured {
		if len(indexed) > 0 {
			if err = engine.DeleteReaderChunkSiteFamily(ctx, siteID); err != nil {
				return "", nil, nil, true, err
			}
			for chunkKey := range indexed {
				deleted = append(deleted, chunkKey)
			}
			sort.Strings(deleted)
		}
		return "", nil, deleted, true, nil
	}

	serving, err := search.LoadServingPublication(ctx, pool, siteID)
	if err != nil {
		return "", nil, nil, false, err
	}
	if serving == nil {
		if len(indexed) > 0 {
			if err = engine.DeleteReaderChunkSiteFamily(ctx, siteID); err != nil {
				return "", nil, nil, false, err
			}
			for chunkKey := range indexed {
				deleted = append(deleted, chunkKey)
			}
			sort.Strings(deleted)
		}
		return "", nil, deleted, false, nil
	}

	if err = engine.EnsureReaderChunkIndex(ctx); err != nil {
		return "", nil, nil, false, fmt.Errorf("ensure reader chunk index: %w", err)
	}
	chunks, err := search.BuildReaderChunksForServing(ctx, pool, siteID, serving, resolved.ModelKey, search.ChunkOptions{})
	if err != nil {
		return "", nil, nil, false, err
	}
	if err = attachReaderChunkVectors(ctx, pool, client, usageWriter, orgID, projectID, siteID, resolved, chunks); err != nil {
		return "", nil, nil, false, err
	}
	if err = upsertReaderChunksInBatches(ctx, engine, chunks); err != nil {
		return "", nil, nil, false, err
	}
	truth := make(map[string]bool, len(chunks))
	for _, c := range chunks {
		truth[c.ChunkKey] = true
		written = append(written, c.ChunkKey)
	}
	var stale []string
	for chunkKey, indexID := range indexed {
		if !truth[chunkKey] {
			stale = append(stale, indexID)
			deleted = append(deleted, chunkKey)
		}
	}
	if err = engine.DeleteReaderChunks(ctx, stale); err != nil {
		return "", nil, nil, false, err
	}
	sort.Strings(deleted)
	return serving.PublicationID, written, deleted, false, nil
}

func reconcileAdminChunksInMeili(ctx context.Context, engine *search.Meili, projectID string, chunks []search.AdminChunkDocument) error {
	if err := engine.EnsureAdminChunkIndex(ctx); err != nil {
		return fmt.Errorf("ensure admin chunk index: %w", err)
	}
	if err := upsertAdminChunksInBatches(ctx, engine, chunks); err != nil {
		return err
	}
	// Reconcile shrunk chunk counts for each touched (kind, entityId, locale).
	type variantKey struct{ kind, entityID, locale string }
	variantChunks := make(map[variantKey]map[string]bool)
	for _, c := range chunks {
		vk := variantKey{c.Kind, c.EntityID, c.Locale}
		if variantChunks[vk] == nil {
			variantChunks[vk] = make(map[string]bool)
		}
		variantChunks[vk][c.ChunkKey] = true
	}
	for vk, keep := range variantChunks {
		existing, err := engine.ListAdminChunkVariantKeys(ctx, projectID, vk.kind, vk.entityID, vk.locale)
		if err != nil {
			return err
		}
		var stale []string
		for chunkKey, indexID := range existing {
			if !keep[chunkKey] {
				stale = append(stale, indexID)
			}
		}
		if err := engine.DeleteAdminChunks(ctx, stale); err != nil {
			return err
		}
	}
	return nil
}

func isAdminChunkDelayedOperation(op string) bool {
	switch op {
	case "draft-save", "faq-draft-save", "mcp.update_document_draft", "mcp.upsert_faq_draft":
		return true
	default:
		return false
	}
}

type chunkQueueTargetKey struct {
	projectID  string
	entityKind string
	entityID   string
	locale     string
}

type chunkQueueEntry struct {
	key         chunkQueueTargetKey
	delayed     bool
	lastEventID string
}

// AdminChunkDelayEnqueuer coalesces admitted admin Core change triggers into
// the persistent admin_chunk_projection_queue table, deferring draft-save
// triggers by the quiet window (capped by MaxDelay) while keeping outbox
// consumption completely decoupled from external Embedding calls.
func AdminChunkDelayEnqueuer(pool *pgxpool.Pool, cfg ChunkProjectionConfig) BatchHandler {
	_, _, logger, _, _, _ := resolveChunkRuntime(pool, cfg)
	quietWindow, maxDelay, _ := resolveChunkDelaySettings(cfg)

	return func(ctx context.Context, events []Event) map[string]error {
		errByID := make(map[string]error)
		if pool == nil || len(events) == 0 {
			return errByID
		}

		var candidates []adminProjectionEvent
		projectSet := make(map[string]bool)
		for _, ev := range events {
			env, err := search.ParseChange(ev.ID, ev.Type, ev.ProjectID, ev.AggregateID, ev.Payload)
			if err != nil {
				continue
			}
			rule, classified := search.ClassifyAdmin(env.Target.Kind)
			if !classified || rule.Role != search.RoleTrigger || !search.AdmittedTrigger(env.Target.Kind, env.Operation) {
				continue
			}
			candidates = append(candidates, adminProjectionEvent{event: ev, envelope: env})
			projectSet[env.ProjectID] = true
		}
		if len(candidates) == 0 {
			return errByID
		}

		projectIDs := make([]string, 0, len(projectSet))
		for pid := range projectSet {
			projectIDs = append(projectIDs, pid)
		}
		sort.Strings(projectIDs)

		enabledProjects := make(map[string]bool, len(projectIDs))
		var active []adminProjectionEvent
		var indirectTargets map[string][]string
		nonKdocDocIDs := make(map[string]bool)

		err := func() error {
			readTx, err := pool.BeginTx(ctx, pgx.TxOptions{AccessMode: pgx.ReadOnly})
			if err != nil {
				return err
			}
			defer func() { _ = readTx.Rollback(ctx) }()

			rows, err := readTx.Query(ctx, `
				SELECT p.id
				FROM projects p
				JOIN organization_ai_settings s ON s.organization_id = p.organization_id
				WHERE p.id = ANY($1::text[]) AND s.enabled = true`, projectIDs)
			if err != nil {
				return err
			}
			for rows.Next() {
				var pid string
				if scanErr := rows.Scan(&pid); scanErr != nil {
					rows.Close()
					return scanErr
				}
				enabledProjects[pid] = true
			}
			if err := rows.Err(); err != nil {
				rows.Close()
				return err
			}
			rows.Close()

			var activeEnvs []search.ChangeEnvelope
			for _, item := range candidates {
				if enabledProjects[item.envelope.ProjectID] {
					active = append(active, item)
					activeEnvs = append(activeEnvs, item.envelope)
				}
			}
			if len(active) == 0 {
				return readTx.Commit(ctx)
			}

			indirectTargets, err = resolveAdminIndirectTargets(ctx, readTx, activeEnvs)
			if err != nil {
				return err
			}
			// P2-T176: explicitly exclude file/board documents so they produce
			// zero dirty chunk queue rows, zero retries, and zero DLQ errors.
			docIDSet := make(map[string]bool)
			for _, env := range activeEnvs {
				switch {
				case search.IsApiEventKind(env.Target.Kind), search.IsFaqEventKind(env.Target.Kind):
				case env.Target.Kind == "space" || env.Target.Kind == "space_node":
					for _, id := range indirectTargets[env.Target.Kind+":"+env.Target.ID] {
						docIDSet[id] = true
					}
				default:
					docIDSet[env.Target.ID] = true
				}
			}
			if len(docIDSet) > 0 {
				ids := make([]string, 0, len(docIDSet))
				for id := range docIDSet {
					ids = append(ids, id)
				}
				kindRows, kErr := readTx.Query(ctx,
					`SELECT id FROM documents WHERE id = ANY($1::text[]) AND document_kind <> 'kdoc'`, ids)
				if kErr != nil {
					return kErr
				}
				for kindRows.Next() {
					var id string
					if scanErr := kindRows.Scan(&id); scanErr != nil {
						kindRows.Close()
						return scanErr
					}
					nonKdocDocIDs[id] = true
				}
				if kErr := kindRows.Err(); kErr != nil {
					kindRows.Close()
					return kErr
				}
				kindRows.Close()
			}
			return readTx.Commit(ctx)
		}()
		if err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				for _, item := range candidates {
					errByID[item.event.ID] = ctxErr
				}
				return errByID
			}
			logger.Warn("admin chunk delay enqueue lookup failed; outbox continues unblocked", "error", err.Error())
			return errByID
		}
		if len(active) == 0 {
			return errByID
		}

		// Coalesce entries by (project_id, entity_kind, entity_id, locale).
		// Keep both whole-entity (locale == "") and explicit locale != "" entries
		// in a mixed batch so variant delete/purge targets can still emit missingVariants
		// when another active variant remains on the entity.
		merged := make(map[chunkQueueTargetKey]*chunkQueueEntry)

		addEntry := func(projectID, kind, entityID, locale string, delayed bool, eventID string) {
			if projectID == "" || entityID == "" {
				return
			}
			k := chunkQueueTargetKey{projectID: projectID, entityKind: kind, entityID: entityID, locale: locale}
			if existing := merged[k]; existing != nil {
				if !delayed {
					existing.delayed = false
				}
				existing.lastEventID = eventID
				return
			}
			merged[k] = &chunkQueueEntry{
				key:         k,
				delayed:     delayed,
				lastEventID: eventID,
			}
		}

		for _, item := range active {
			env := item.envelope
			delayed := isAdminChunkDelayedOperation(env.Operation)
			switch {
			case search.IsApiEventKind(env.Target.Kind):
				addEntry(env.ProjectID, "api_contract", env.Target.ID, "und", delayed, item.event.ID)
			case search.IsFaqEventKind(env.Target.Kind):
				if env.Target.Kind == "faq_category" {
					for _, faqID := range indirectTargets["faq_category:"+env.Target.ID] {
						addEntry(env.ProjectID, "faq", faqID, "", delayed, item.event.ID)
					}
				} else {
					locale := ""
					if env.Target.Kind != "faq" && env.Target.Locale != nil {
						locale = *env.Target.Locale
					}
					addEntry(env.ProjectID, "faq", env.Target.ID, locale, delayed, item.event.ID)
				}
			case env.Target.Kind == "space" || env.Target.Kind == "space_node":
				for _, docID := range indirectTargets[env.Target.Kind+":"+env.Target.ID] {
					if nonKdocDocIDs[docID] {
						continue
					}
					addEntry(env.ProjectID, "document", docID, "", delayed, item.event.ID)
				}
			case env.Target.Kind == "document":
				if nonKdocDocIDs[env.Target.ID] {
					continue
				}
				addEntry(env.ProjectID, "document", env.Target.ID, "", delayed, item.event.ID)
			default:
				if nonKdocDocIDs[env.Target.ID] {
					continue
				}
				locale := ""
				if env.Target.Locale != nil {
					locale = *env.Target.Locale
				}
				addEntry(env.ProjectID, "document", env.Target.ID, locale, delayed, item.event.ID)
			}
		}

		if len(merged) == 0 {
			return errByID
		}

		entries := make([]*chunkQueueEntry, 0, len(merged))
		for _, entry := range merged {
			entries = append(entries, entry)
		}
		sort.Slice(entries, func(i, j int) bool {
			a, b := entries[i].key, entries[j].key
			if a.projectID != b.projectID {
				return a.projectID < b.projectID
			}
			if a.entityKind != b.entityKind {
				return a.entityKind < b.entityKind
			}
			if a.entityID != b.entityID {
				return a.entityID < b.entityID
			}
			return a.locale < b.locale
		})

		quietUs := quietWindow.Microseconds()
		maxUs := maxDelay.Microseconds()
		if err := func() error {
			writeTx, err := pool.Begin(ctx)
			if err != nil {
				return err
			}
			defer func() { _ = writeTx.Rollback(ctx) }()

			batch := &pgx.Batch{}
			for _, entry := range entries {
				if entry.delayed {
					batch.Queue(`
						INSERT INTO admin_chunk_projection_queue (
							project_id, entity_kind, entity_id, locale,
							dirty_version, first_dirty_at, last_dirty_at, available_at,
							attempts, last_error, last_event_id, created_at, updated_at
						) VALUES (
							$1, $2, $3, $4,
							1, clock_timestamp(), clock_timestamp(),
							LEAST(clock_timestamp() + ($6::bigint * interval '1 microsecond'), clock_timestamp() + ($5::bigint * interval '1 microsecond')),
							0, NULL, $7, clock_timestamp(), clock_timestamp()
						)
						ON CONFLICT (project_id, entity_kind, entity_id, locale)
						DO UPDATE SET
							dirty_version = admin_chunk_projection_queue.dirty_version + 1,
							first_dirty_at = CASE
								WHEN admin_chunk_projection_queue.attempts > 0 THEN clock_timestamp()
								ELSE admin_chunk_projection_queue.first_dirty_at
							END,
							last_dirty_at = GREATEST(admin_chunk_projection_queue.last_dirty_at, clock_timestamp()),
							available_at = LEAST(
								CASE
									WHEN admin_chunk_projection_queue.attempts > 0 THEN clock_timestamp()
									ELSE admin_chunk_projection_queue.first_dirty_at
								END + ($6::bigint * interval '1 microsecond'),
								clock_timestamp() + ($5::bigint * interval '1 microsecond')
							),
							attempts = 0,
							last_error = NULL,
							last_event_id = EXCLUDED.last_event_id,
							updated_at = clock_timestamp()`,
						entry.key.projectID, entry.key.entityKind, entry.key.entityID, entry.key.locale,
						quietUs, maxUs, entry.lastEventID)
				} else {
					batch.Queue(`
						INSERT INTO admin_chunk_projection_queue (
							project_id, entity_kind, entity_id, locale,
							dirty_version, first_dirty_at, last_dirty_at, available_at,
							attempts, last_error, last_event_id, created_at, updated_at
						) VALUES (
							$1, $2, $3, $4,
							1, clock_timestamp(), clock_timestamp(), clock_timestamp(),
							0, NULL, $5, clock_timestamp(), clock_timestamp()
						)
						ON CONFLICT (project_id, entity_kind, entity_id, locale)
						DO UPDATE SET
							dirty_version = admin_chunk_projection_queue.dirty_version + 1,
							first_dirty_at = CASE
								WHEN admin_chunk_projection_queue.attempts > 0 THEN clock_timestamp()
								ELSE admin_chunk_projection_queue.first_dirty_at
							END,
							last_dirty_at = GREATEST(admin_chunk_projection_queue.last_dirty_at, clock_timestamp()),
							available_at = LEAST(admin_chunk_projection_queue.available_at, clock_timestamp()),
							attempts = 0,
							last_error = NULL,
							last_event_id = EXCLUDED.last_event_id,
							updated_at = clock_timestamp()`,
						entry.key.projectID, entry.key.entityKind, entry.key.entityID, entry.key.locale,
						entry.lastEventID)
				}
			}
			if err := writeTx.SendBatch(ctx, batch).Close(); err != nil {
				return err
			}
			return writeTx.Commit(ctx)
		}(); err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				for _, item := range active {
					errByID[item.event.ID] = ctxErr
				}
				return errByID
			}
			logger.Warn("admin chunk delay enqueue commit failed; outbox continues unblocked", "error", err.Error())
		}
		return errByID
	}
}

// AdminChunkDelayEnqueueHandler adapts AdminChunkDelayEnqueuer for single-event callers.
func AdminChunkDelayEnqueueHandler(pool *pgxpool.Pool, cfg ChunkProjectionConfig) Handler {
	enqueuer := AdminChunkDelayEnqueuer(pool, cfg)
	return func(ctx context.Context, event Event) error {
		errs := enqueuer(ctx, []Event{event})
		return errs[event.ID]
	}
}

type adminChunkQueueItem struct {
	projectID    string
	entityKind   string
	entityID     string
	locale       string
	dirtyVersion int64
	attempts     int
}

// RunAdminChunkDelayQueue periodically drains due admin chunk projection queue
// entries until ctx is canceled.
func RunAdminChunkDelayQueue(ctx context.Context, pool *pgxpool.Pool, engine *search.Meili, cfg ChunkProjectionConfig) {
	if pool == nil || engine == nil {
		return
	}
	if cfg.Locker == nil {
		cfg.Locker = NewChunkKeyLocker()
	}
	_, _, _, _, _, pollInterval := resolveChunkRuntime(pool, cfg)
	_, _, batchSize := resolveChunkDelaySettings(cfg)

	ticker := time.NewTicker(pollInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			for ctx.Err() == nil {
				processed := ProcessDueAdminChunkQueue(ctx, pool, engine, cfg)
				if processed < batchSize {
					break
				}
			}
		}
	}
}

// ProcessDueAdminChunkQueue claims up to BatchSize due rows from
// admin_chunk_projection_queue using FOR UPDATE SKIP LOCKED in a short claim
// transaction, commits the lease immediately, runs Embedding/Meilisearch I/O
// outside any DB transaction, and deletes or reschedules rows fenced by
// (dirty_version, attempts).
func ProcessDueAdminChunkQueue(ctx context.Context, pool *pgxpool.Pool, engine *search.Meili, cfg ChunkProjectionConfig) int {
	if pool == nil || engine == nil {
		return 0
	}
	if cfg.Locker == nil {
		cfg.Locker = NewChunkKeyLocker()
	}
	client, usageWriter, logger, retryBase, maxAttempts, _ := resolveChunkRuntime(pool, cfg)
	_, _, batchSize := resolveChunkDelaySettings(cfg)

	var items []adminChunkQueueItem
	err := func() error {
		claimTx, err := pool.Begin(ctx)
		if err != nil {
			return err
		}
		defer func() { _ = claimTx.Rollback(ctx) }()

		rows, err := claimTx.Query(ctx, `
			SELECT project_id, entity_kind, entity_id, locale, dirty_version, attempts
			FROM admin_chunk_projection_queue
			WHERE available_at <= clock_timestamp() AND attempts < $1
			ORDER BY available_at ASC, project_id ASC, entity_kind ASC, entity_id ASC, locale ASC
			LIMIT $2
			FOR UPDATE SKIP LOCKED`, maxAttempts, batchSize)
		if err != nil {
			return err
		}
		for rows.Next() {
			var it adminChunkQueueItem
			if scanErr := rows.Scan(&it.projectID, &it.entityKind, &it.entityID, &it.locale, &it.dirtyVersion, &it.attempts); scanErr != nil {
				rows.Close()
				return scanErr
			}
			items = append(items, it)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()
		if len(items) == 0 {
			return claimTx.Commit(ctx)
		}

		leaseBatch := &pgx.Batch{}
		for i := range items {
			items[i].attempts++
			leaseBatch.Queue(`
				UPDATE admin_chunk_projection_queue
				SET available_at = clock_timestamp() + ($5::bigint * interval '1 microsecond'),
				    attempts = attempts + 1,
				    updated_at = clock_timestamp()
				WHERE project_id = $1 AND entity_kind = $2 AND entity_id = $3 AND locale = $4
				  AND dirty_version = $6`,
				items[i].projectID, items[i].entityKind, items[i].entityID, items[i].locale,
				chunkRetryLease.Microseconds(), items[i].dirtyVersion)
		}
		if err := claimTx.SendBatch(ctx, leaseBatch).Close(); err != nil {
			return err
		}
		return claimTx.Commit(ctx)
	}()
	if err != nil {
		if ctx.Err() == nil {
			logger.Warn("admin chunk queue claim failed", "error", err.Error())
		}
		return 0
	}
	if len(items) == 0 {
		return 0
	}

	releaseLease := func(it adminChunkQueueItem) {
		relCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second)
		defer cancel()
		_, _ = pool.Exec(relCtx, `
			UPDATE admin_chunk_projection_queue
			SET available_at = clock_timestamp(),
			    attempts = GREATEST(attempts - 1, 0),
			    updated_at = clock_timestamp()
			WHERE project_id = $1 AND entity_kind = $2 AND entity_id = $3 AND locale = $4
			  AND dirty_version = $5 AND attempts = $6`,
			it.projectID, it.entityKind, it.entityID, it.locale, it.dirtyVersion, it.attempts)
	}

	processed := 0
	for i, it := range items {
		if ctx.Err() != nil {
			for _, rem := range items[i:] {
				releaseLease(rem)
			}
			break
		}

		procErr := processAdminChunkQueueItem(ctx, pool, engine, client, usageWriter, cfg, it)
		if procErr != nil {
			if ctx.Err() != nil {
				for _, rem := range items[i:] {
					releaseLease(rem)
				}
				break
			}
			backoff := NextBackoff(retryBase, it.attempts)
			writeCtx, cancelWrite := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
			tag, dbErr := pool.Exec(writeCtx, `
				UPDATE admin_chunk_projection_queue
				SET last_error = $5,
				    available_at = clock_timestamp() + ($6::bigint * interval '1 microsecond'),
				    updated_at = clock_timestamp()
				WHERE project_id = $1 AND entity_kind = $2 AND entity_id = $3 AND locale = $4
				  AND dirty_version = $7 AND attempts = $8`,
				it.projectID, it.entityKind, it.entityID, it.locale,
				errorMessage(procErr), backoff.Microseconds(), it.dirtyVersion, it.attempts)
			cancelWrite()
			if dbErr != nil {
				logger.Error("admin chunk queue failure bookkeeping failed",
					"project_id", it.projectID, "kind", it.entityKind, "entity_id", it.entityID,
					"attempt", it.attempts, "error", dbErr.Error(), "cause", procErr.Error())
			} else if tag.RowsAffected() == 0 {
				logger.Debug("admin chunk queue retry fenced by newer edit or lease takeover",
					"project_id", it.projectID, "kind", it.entityKind, "entity_id", it.entityID,
					"dirty_version", it.dirtyVersion, "attempt", it.attempts)
			} else {
				logger.Warn("admin chunk delay projection failed; isolated retry scheduled",
					"project_id", it.projectID, "kind", it.entityKind, "entity_id", it.entityID,
					"attempt", it.attempts, "retry_at", time.Now().Add(backoff).UTC().Format(time.RFC3339Nano),
					"error", procErr.Error())
			}
			continue
		}

		delCtx, cancelDel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
		tag, dbErr := pool.Exec(delCtx, `
			DELETE FROM admin_chunk_projection_queue
			WHERE project_id = $1 AND entity_kind = $2 AND entity_id = $3 AND locale = $4
			  AND dirty_version = $5`,
			it.projectID, it.entityKind, it.entityID, it.locale, it.dirtyVersion)
		cancelDel()
		if dbErr != nil {
			logger.Warn("admin chunk queue delete completed row failed",
				"project_id", it.projectID, "kind", it.entityKind, "entity_id", it.entityID, "error", dbErr.Error())
		} else if tag.RowsAffected() == 0 {
			logger.Debug("admin chunk queue retained row after concurrent dirty_version bump",
				"project_id", it.projectID, "kind", it.entityKind, "entity_id", it.entityID, "dirty_version", it.dirtyVersion)
		}
		processed++
	}
	return processed
}

func processAdminChunkQueueItem(
	ctx context.Context,
	pool *pgxpool.Pool,
	engine *search.Meili,
	client *ai.Client,
	usageWriter ai.UsageWriter,
	cfg ChunkProjectionConfig,
	it adminChunkQueueItem,
) error {
	unlock := cfg.Locker.lock(fmt.Sprintf("admin:%s:%s:%s", it.projectID, it.entityKind, it.entityID))
	defer unlock()

	var orgID string
	err := pool.QueryRow(ctx, `SELECT organization_id FROM projects WHERE id = $1`, it.projectID).Scan(&orgID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}

	resolved, err := ResolveOrgEmbedding(ctx, pool, orgID, cfg.EnvAI, cfg.SecretKey)
	if err != nil {
		return err
	}
	if !resolved.Configured {
		return nil
	}

	var (
		chunks          []search.AdminChunkDocument
		missingFamilies []string
		missingVariants []search.ProjectionTarget
	)
	switch it.entityKind {
	case "api_contract":
		chunks, missingFamilies, err = search.LoadAdminAPITargetChunks(ctx, pool, []search.ApiTarget{{ApiDefinitionID: it.entityID}}, resolved.ModelKey)
	case "faq":
		chunks, missingFamilies, missingVariants, err = search.LoadAdminFaqTargetChunks(ctx, pool, []search.FaqTarget{{FaqID: it.entityID, Locale: it.locale}}, resolved.ModelKey, search.ChunkOptions{})
	case "document":
		chunks, missingFamilies, missingVariants, err = search.LoadAdminDocumentTargetChunks(ctx, pool, []search.ProjectionTarget{{DocumentID: it.entityID, Locale: it.locale}}, resolved.ModelKey, search.ChunkOptions{})
	default:
		return fmt.Errorf("unsupported admin chunk queue entity_kind %q", it.entityKind)
	}
	if err != nil {
		return err
	}

	if len(chunks) > 0 {
		if err := attachAdminChunkVectors(ctx, pool, client, usageWriter, orgID, it.projectID, resolved, chunks); err != nil {
			return err
		}
		if err := reconcileAdminChunksInMeili(ctx, engine, it.projectID, chunks); err != nil {
			return err
		}
	}

	for _, variant := range missingVariants {
		if err := engine.DeleteAdminChunkVariant(ctx, it.projectID, it.entityKind, variant.DocumentID, variant.Locale); err != nil {
			return err
		}
	}
	for _, entityID := range missingFamilies {
		if err := engine.DeleteAdminChunkFamily(ctx, it.projectID, it.entityKind, entityID); err != nil {
			return err
		}
	}
	return nil
}
