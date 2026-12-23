package cache_test

import (
	"context"
	"errors"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/cache"
	"github.com/zitadel/zitadel/internal/cache/connector/gomap"
)

type readThroughIndex int

const (
	readThroughIndexID readThroughIndex = iota
	readThroughIndexName
)

type readThroughObject struct {
	id, name string
	version  int
}

func (o *readThroughObject) Keys(index readThroughIndex) []string {
	switch index {
	case readThroughIndexID:
		return []string{o.id}
	case readThroughIndexName:
		return []string{o.name}
	default:
		return nil
	}
}

type readThroughCache = cache.Cache[readThroughIndex, string, *readThroughObject]

func newReadThroughCache(ctx context.Context) readThroughCache {
	return gomap.NewCache[readThroughIndex, string, *readThroughObject](ctx, []readThroughIndex{readThroughIndexID, readThroughIndexName}, cache.Config{})
}

// beforeSetCache calls beforeSet once, right before the object is set.
type beforeSetCache struct {
	readThroughCache
	beforeSet func()
}

func (c *beforeSetCache) Set(ctx context.Context, value *readThroughObject) {
	if beforeSet := c.beforeSet; beforeSet != nil {
		c.beforeSet = nil
		beforeSet()
	}
	c.readThroughCache.Set(ctx, value)
}

func TestReadThrough_Get(t *testing.T) {
	ctx := context.Background()
	r := cache.NewReadThrough(newReadThroughCache(ctx))
	var loads int
	load := func(context.Context) (*readThroughObject, error) {
		loads++
		return &readThroughObject{id: "id", name: "name", version: loads}, nil
	}

	got, err := r.Get(ctx, readThroughIndexName, "name", load)
	require.NoError(t, err)
	assert.Equal(t, 1, got.version)

	got, err = r.Get(ctx, readThroughIndexID, "id", load)
	require.NoError(t, err)
	assert.Equal(t, 1, got.version, "object must be cached for all indices")

	require.NoError(t, r.Invalidate(ctx, readThroughIndexID, "id"))
	got, err = r.Get(ctx, readThroughIndexName, "name", load)
	require.NoError(t, err)
	assert.Equal(t, 2, got.version)

	require.NoError(t, r.Truncate(ctx))
	got, err = r.Get(ctx, readThroughIndexName, "name", load)
	require.NoError(t, err)
	assert.Equal(t, 3, got.version)
}

func TestReadThrough_Get_loadError(t *testing.T) {
	ctx := context.Background()
	r := cache.NewReadThrough(newReadThroughCache(ctx))
	object := &readThroughObject{id: "id", name: "name"}
	wantErr := errors.New("load failed")

	got, err := r.Get(ctx, readThroughIndexID, "id", func(context.Context) (*readThroughObject, error) {
		return object, wantErr
	})
	require.ErrorIs(t, err, wantErr)
	assert.Same(t, object, got)

	var loaded bool
	_, err = r.Get(ctx, readThroughIndexID, "id", func(context.Context) (*readThroughObject, error) {
		loaded = true
		return object, nil
	})
	require.NoError(t, err)
	assert.True(t, loaded, "object of a failed load must not be cached")
}

// The object changes and is invalidated while a request is still loading its previous version.
// The previous version must not be returned to later requests.
func TestReadThrough_Get_invalidatedMeanwhile(t *testing.T) {
	invalidations := map[string]func(context.Context, *cache.ReadThrough[readThroughIndex, string, *readThroughObject]) error{
		"invalidate": func(ctx context.Context, r *cache.ReadThrough[readThroughIndex, string, *readThroughObject]) error {
			return r.Invalidate(ctx, readThroughIndexID, "id")
		},
		"truncate": func(ctx context.Context, r *cache.ReadThrough[readThroughIndex, string, *readThroughObject]) error {
			return r.Truncate(ctx)
		},
	}
	for name, invalidate := range invalidations {
		for _, duringSet := range []bool{false, true} {
			phase := "during load"
			if duringSet {
				phase = "before set"
			}
			t.Run(name+" "+phase, func(t *testing.T) {
				ctx, cancel := context.WithCancel(context.Background())
				defer cancel()
				c := &beforeSetCache{readThroughCache: newReadThroughCache(ctx)}
				r := cache.NewReadThrough[readThroughIndex, string, *readThroughObject](c)
				version := 1
				change := func() {
					version = 2
					require.NoError(t, invalidate(ctx, r))
				}

				got, err := r.Get(ctx, readThroughIndexName, "name", func(context.Context) (*readThroughObject, error) {
					object := &readThroughObject{id: "id", name: "name", version: version}
					if duringSet {
						c.beforeSet = change
					} else {
						change()
					}
					return object, nil
				})
				require.NoError(t, err)
				assert.Equal(t, 1, got.version)

				load := func(context.Context) (*readThroughObject, error) {
					return &readThroughObject{id: "id", name: "name", version: version}, nil
				}
				got, err = r.Get(ctx, readThroughIndexName, "name", load)
				require.NoError(t, err)
				assert.Equal(t, 2, got.version, "outdated object is still returned")

				version = 3
				got, err = r.Get(ctx, readThroughIndexID, "id", load)
				require.NoError(t, err)
				assert.Equal(t, 2, got.version, "the object loaded after the invalidation must be cached")
			})
		}
	}
}
