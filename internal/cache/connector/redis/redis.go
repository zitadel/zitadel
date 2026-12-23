package redis

import (
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/redis/go-redis/v9"

	"github.com/zitadel/zitadel/internal/cache"
	"github.com/zitadel/zitadel/internal/telemetry/tracing"
)

var (
	//go:embed _select.lua
	selectComponent string
	//go:embed _util.lua
	utilComponent string
	//go:embed _remove.lua
	removeComponent string
	//go:embed set.lua
	setScript string
	//go:embed get.lua
	getScript string
	//go:embed get_or_lease.lua
	getOrLeaseScript string
	//go:embed invalidate.lua
	invalidateScript string

	// Don't mind the creative "import"
	setParsed        = redis.NewScript(strings.Join([]string{selectComponent, utilComponent, setScript}, "\n"))
	getParsed        = redis.NewScript(strings.Join([]string{selectComponent, utilComponent, removeComponent, getScript}, "\n"))
	getOrLeaseParsed = redis.NewScript(strings.Join([]string{selectComponent, utilComponent, removeComponent, "local function get()", getScript, "end", getOrLeaseScript}, "\n"))
	invalidateParsed = redis.NewScript(strings.Join([]string{selectComponent, utilComponent, removeComponent, invalidateScript}, "\n"))
)

// leaseTTL limits how long a load can take for its object to be cached.
// It also removes the lease of versions which are no longer in use.
const leaseTTL = time.Minute

type redisCache[I, K comparable, V cache.Entry[I, K]] struct {
	db             int
	zitadelVersion string
	config         *cache.Config
	indices        []I
	connector      *Connector
	logger         *slog.Logger
}

// NewCache returns a cache that stores and retrieves object using single Redis.
func NewCache[I, K comparable, V cache.Entry[I, K]](config cache.Config, zitadelVersion string, client *Connector, db int, indices []I) cache.Cache[I, K, V] {
	return &redisCache[I, K, V]{
		config:         &config,
		zitadelVersion: zitadelVersion,
		db:             db,
		indices:        indices,
		connector:      client,
		logger:         config.Log.Slog(),
	}
}

func (c *redisCache[I, K, V]) Set(ctx context.Context, value V) {
	if _, err := c.set(ctx, value, ""); err != nil {
		c.logger.ErrorContext(ctx, "redis cache set", "err", err)
	}
}

// SetWithLease implements [cache.LeaseCache].
func (c *redisCache[I, K, V]) SetWithLease(ctx context.Context, value V, lease cache.Lease) {
	if lease == "" {
		return
	}
	if _, err := c.set(ctx, value, lease); err != nil {
		c.logger.ErrorContext(ctx, "redis cache set with lease", "err", err)
	}
}

// set the object if the lease is valid, or unconditionally if it is empty.
func (c *redisCache[I, K, V]) set(ctx context.Context, value V, lease cache.Lease) (objectID string, err error) {
	ctx, span := tracing.NewSpan(ctx)
	defer func() { span.EndWithError(err) }()

	// Internal ID used for the object
	objectID = uuid.NewString()
	keys := []string{objectID, c.leaseKey()}
	// flatten the secondary keys
	for _, index := range c.indices {
		keys = append(keys, c.redisIndexKeys(index, value.Keys(index)...)...)
	}
	var buf strings.Builder
	err = json.NewEncoder(&buf).Encode(value)
	if err != nil {
		return "", err
	}
	err = setParsed.Run(ctx, c.connector, keys,
		c.db,                                   // DB namespace
		buf.String(),                           // object
		int64(c.config.LastUseAge/time.Second), // usage_lifetime
		int64(c.config.MaxAge/time.Second),     // max_age,
		string(lease),                          // lease
	).Err()
	// redis.Nil is always returned because the script doesn't have a return value.
	if err != nil && !errors.Is(err, redis.Nil) {
		return "", err
	}
	return objectID, nil
}

func (c *redisCache[I, K, V]) Get(ctx context.Context, index I, key K) (value V, ok bool) {
	var (
		obj any
		err error
	)
	ctx, span := tracing.NewSpan(ctx)
	defer func() {
		if errors.Is(err, redis.Nil) {
			err = nil
		}
		span.EndWithError(err)
	}()

	logger := c.logger.With("index", index, "key", key)
	obj, err = getParsed.Run(ctx, c.connector, c.redisIndexKeys(index, key), c.db).Result()
	if err != nil && !errors.Is(err, redis.Nil) {
		logger.ErrorContext(ctx, "redis cache get", "err", err)
		return value, false
	}
	data, ok := obj.(string)
	if !ok {
		logger.With("err", err).InfoContext(ctx, "redis cache miss")
		return value, false
	}
	err = json.NewDecoder(strings.NewReader(data)).Decode(&value)
	if err != nil {
		logger.ErrorContext(ctx, "redis cache get", "err", fmt.Errorf("decode: %w", err))
		return value, false
	}
	return value, true
}

// GetOrLease implements [cache.LeaseCache].
func (c *redisCache[I, K, V]) GetOrLease(ctx context.Context, index I, key K) (value V, lease cache.Lease, ok bool) {
	var err error
	ctx, span := tracing.NewSpan(ctx)
	defer func() { span.EndWithError(err) }()

	logger := c.logger.With("index", index, "key", key)
	result, err := getOrLeaseParsed.Run(ctx, c.connector, append(c.redisIndexKeys(index, key), c.leaseKey()),
		c.db,                        // DB namespace
		uuid.NewString(),            // new_lease
		int64(leaseTTL/time.Second), // lease_ttl
	).Slice()
	if err != nil {
		logger.ErrorContext(ctx, "redis cache get or lease", "err", err)
		return value, "", false
	}
	if len(result) == 2 {
		logger.InfoContext(ctx, "redis cache miss")
		token, _ := result[1].(string)
		return value, cache.Lease(token), false
	}
	data, _ := result[0].(string)
	err = json.NewDecoder(strings.NewReader(data)).Decode(&value)
	if err != nil {
		logger.ErrorContext(ctx, "redis cache get or lease", "err", fmt.Errorf("decode: %w", err))
		// There is no lease to replace the object, so it must be removed for the next request.
		if invalidateErr := c.Invalidate(ctx, index, key); invalidateErr != nil {
			logger.ErrorContext(ctx, "redis cache invalidate", "err", invalidateErr)
		}
		return value, "", false
	}
	return value, "", true
}

func (c *redisCache[I, K, V]) Invalidate(ctx context.Context, index I, key ...K) (err error) {
	ctx, span := tracing.NewSpan(ctx)
	defer func() { span.EndWithError(err) }()

	if len(key) == 0 {
		return nil
	}
	keys := append([]string{c.leaseKey()}, c.redisIndexKeys(index, key...)...)
	err = invalidateParsed.Run(ctx, c.connector, keys, c.db).Err()
	// redis.Nil is always returned because the script doesn't have a return value.
	if err != nil && !errors.Is(err, redis.Nil) {
		return err
	}
	return nil
}

func (c *redisCache[I, K, V]) Delete(ctx context.Context, index I, key ...K) (err error) {
	ctx, span := tracing.NewSpan(ctx)
	defer func() { span.EndWithError(err) }()

	if len(key) == 0 {
		return nil
	}
	pipe := c.connector.Pipeline()
	pipe.Select(ctx, c.db)
	pipe.Del(ctx, c.redisIndexKeys(index, key...)...)
	_, err = pipe.Exec(ctx)
	return err
}

func (c *redisCache[I, K, V]) Truncate(ctx context.Context) (err error) {
	ctx, span := tracing.NewSpan(ctx)
	defer func() { span.EndWithError(err) }()

	pipe := c.connector.Pipeline()
	pipe.Select(ctx, c.db)
	pipe.FlushDB(ctx)
	_, err = pipe.Exec(ctx)
	return err
}

// leaseKey returns the redis key of the current lease.
// It is shared by all objects of the cache.
func (c *redisCache[I, K, V]) leaseKey() string {
	return c.zitadelVersion + ":lease"
}

func (c *redisCache[I, K, V]) redisIndexKeys(index I, keys ...K) []string {
	out := make([]string, len(keys))
	for i, k := range keys {
		out[i] = fmt.Sprintf("%s:%v:%v", c.zitadelVersion, index, k)
	}
	return out
}
