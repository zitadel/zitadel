package cache

import (
	"context"
	"sync/atomic"

	"github.com/zitadel/zitadel/backend/v3/instrumentation/logging"
)

// ReadThrough returns objects from a [Cache] and loads them from their source, typically the database, on a cache miss.
//
// An object can change while it is being loaded. If the invalidation for that change arrives before the
// loaded object is set, there is nothing to invalidate yet. The outdated object would then be set afterwards
// and returned until it expires. ReadThrough does not keep objects that were loaded during an invalidation.
//
// If the cache is a [LeaseCache], invalidations by all processes that share the cache are considered.
// Otherwise only invalidations by the same ReadThrough are.
type ReadThrough[I, K comparable, V Entry[I, K]] struct {
	cache Cache[I, K, V]
	// leases is the same cache, or nil if it doesn't support leases.
	leases LeaseCache[I, K, V]
	// invalidations counts the calls to Invalidate and Truncate for all objects,
	// because the keys of an object are only known after it is loaded.
	invalidations atomic.Uint64
}

func NewReadThrough[I, K comparable, V Entry[I, K]](cache Cache[I, K, V]) *ReadThrough[I, K, V] {
	leases, _ := cache.(LeaseCache[I, K, V])
	return &ReadThrough[I, K, V]{cache: cache, leases: leases}
}

// Get an object through the specified index.
// On a cache miss the object is obtained from load and set in the cache.
// If load returns an error, its results are returned as they are and nothing is cached.
func (r *ReadThrough[I, K, V]) Get(ctx context.Context, index I, key K, load func(context.Context) (V, error)) (V, error) {
	if r.leases != nil {
		return r.getWithLease(ctx, index, key, load)
	}
	if value, ok := r.cache.Get(ctx, index, key); ok {
		return value, nil
	}

	before := r.invalidations.Load()
	value, err := load(ctx)
	if err != nil {
		return value, err
	}
	if r.invalidations.Load() != before {
		return value, nil
	}
	r.cache.Set(ctx, value)
	// An invalidation between the check above and Set may have missed the object as well.
	// Invalidations counted after this check find the object in the cache.
	if r.invalidations.Load() != before {
		// The outdated object must be removed, even if the caller is already gone.
		err := r.cache.Invalidate(context.WithoutCancel(ctx), index, value.Keys(index)...)
		logging.OnError(ctx, err).Warn("cache invalidation after load failed")
	}
	return value, nil
}

func (r *ReadThrough[I, K, V]) getWithLease(ctx context.Context, index I, key K, load func(context.Context) (V, error)) (V, error) {
	value, lease, ok := r.leases.GetOrLease(ctx, index, key)
	if ok {
		return value, nil
	}
	value, err := load(ctx)
	if err != nil {
		return value, err
	}
	r.leases.SetWithLease(ctx, value, lease)
	return value, nil
}

// Invalidate implements the method of [Cache].
func (r *ReadThrough[I, K, V]) Invalidate(ctx context.Context, index I, key ...K) error {
	// Must be counted before the invalidation, see Get.
	r.invalidations.Add(1)
	return r.cache.Invalidate(ctx, index, key...)
}

// Truncate implements the method of [Cache].
func (r *ReadThrough[I, K, V]) Truncate(ctx context.Context) error {
	// Must be counted before the truncation, see Get.
	r.invalidations.Add(1)
	return r.cache.Truncate(ctx)
}
