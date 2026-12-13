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
	EnvAI        ai.EnvConfig
	SecretKey    []byte
	Client       *ai.Client
	Usage        ai.UsageWriter
	Locker       *ChunkKeyLocker
	RetryBackoff time.Duration
	MaxAttempts  int
	PollInterval time.Duration
	Logger       *slog.Logger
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

		if len(chunks) > 0 {
			if err := attachAdminChunkVectors(ctx, pool, client, usageWriter, orgID, envelope.ProjectID, resolved, chunks); err != nil {
				return err
			}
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
				existing, err := engine.ListAdminChunkVariantKeys(ctx, envelope.ProjectID, vk.kind, vk.entityID, vk.locale)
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
