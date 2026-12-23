package redis

import (
	"context"
	"testing"

	"github.com/alicebob/miniredis/v2"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/cache"
)

type testReadThrough = cache.ReadThrough[testIndex, string, *testObject]

// startProcess returns the ReadThrough of another process with its own connection to the server.
func startProcess(t *testing.T, server *miniredis.Miniredis) *testReadThrough {
	connector, err := NewConnector(Config{
		Enabled:          true,
		Network:          "tcp",
		Addr:             server.Addr(),
		DisableIndentity: true,
	})
	require.NoError(t, err)
	t.Cleanup(func() { connector.Close() })
	return cache.NewReadThrough(NewCache[testIndex, string, *testObject](cache.Config{Log: testLogConfig}, "VERSION", connector, testDB, testIndices))
}

// An object changes and is invalidated by one process, while another process is still loading its previous version.
// The previous version must not be returned to later requests of any process.
func TestReadThrough_invalidatedByOtherProcess(t *testing.T) {
	outdated := &testObject{ID: "one", Name: []string{"foo", "outdated"}}
	current := &testObject{ID: "one", Name: []string{"foo", "current"}}

	tests := []struct {
		name       string
		invalidate func(context.Context, *testReadThrough) error
	}{
		{
			name: "invalidate",
			invalidate: func(ctx context.Context, r *testReadThrough) error {
				return r.Invalidate(ctx, testIndexID, "one")
			},
		},
		{
			name: "truncate",
			invalidate: func(ctx context.Context, r *testReadThrough) error {
				return r.Truncate(ctx)
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx := context.Background()
			server := miniredis.RunT(t)
			process1, process2 := startProcess(t, server), startProcess(t, server)

			got, err := process1.Get(ctx, testIndexName, "foo", func(ctx context.Context) (*testObject, error) {
				// the outdated object was read, now it changes
				return outdated, tt.invalidate(ctx, process2)
			})
			require.NoError(t, err)
			assert.Equal(t, outdated, got)

			for _, process := range []*testReadThrough{process1, process2} {
				got, err = process.Get(ctx, testIndexName, "foo", func(context.Context) (*testObject, error) {
					return current, nil
				})
				require.NoError(t, err)
				assert.Equal(t, current, got, "outdated object is still returned")
			}
		})
	}
}

func Test_redisCache_leases(t *testing.T) {
	ctx := context.Background()
	object := &testObject{ID: "one", Name: []string{"foo"}}
	getLease := func(t *testing.T, c cache.LeaseCache[testIndex, string, *testObject]) cache.Lease {
		_, lease, ok := c.GetOrLease(ctx, testIndexID, "one")
		require.False(t, ok)
		require.NotEmpty(t, lease)
		return lease
	}

	tests := []struct {
		name    string
		revoke  func(*testing.T, cache.Cache[testIndex, string, *testObject], *miniredis.Miniredis)
		wantSet bool
	}{
		{
			name:    "valid",
			revoke:  func(*testing.T, cache.Cache[testIndex, string, *testObject], *miniredis.Miniredis) {},
			wantSet: true,
		},
		{
			name: "revoked by invalidation of any object",
			revoke: func(t *testing.T, c cache.Cache[testIndex, string, *testObject], _ *miniredis.Miniredis) {
				require.NoError(t, c.Invalidate(ctx, testIndexID, "other"))
			},
		},
		{
			name: "revoked by truncate",
			revoke: func(t *testing.T, c cache.Cache[testIndex, string, *testObject], _ *miniredis.Miniredis) {
				require.NoError(t, c.Truncate(ctx))
			},
		},
		{
			name: "expired",
			revoke: func(_ *testing.T, _ cache.Cache[testIndex, string, *testObject], s *miniredis.Miniredis) {
				s.FastForward(leaseTTL)
			},
		},
	}
	for _, tt := range tests {
		// The next request can obtain a new lease before the object is set with the previous one.
		for _, renew := range []bool{false, true} {
			name := tt.name
			if renew {
				name += ", obtained again"
			}
			t.Run(name, func(t *testing.T) {
				c, server := prepareCache(t, cache.Config{})
				leases := c.(cache.LeaseCache[testIndex, string, *testObject])
				lease := getLease(t, leases)
				assert.Equal(t, leaseTTL, server.TTL("VERSION:lease"))
				tt.revoke(t, c, server)
				if renew {
					assert.Equal(t, tt.wantSet, lease == getLease(t, leases))
				}
				leases.SetWithLease(ctx, object, lease)

				got, _, ok := leases.GetOrLease(ctx, testIndexName, "foo")
				assert.Equal(t, tt.wantSet, ok)
				if tt.wantSet {
					assert.Equal(t, object, got)
				}
			})
		}
	}

	t.Run("empty lease", func(t *testing.T) {
		c, _ := prepareCache(t, cache.Config{})
		c.(cache.LeaseCache[testIndex, string, *testObject]).SetWithLease(ctx, object, "")
		_, ok := c.Get(ctx, testIndexID, "one")
		assert.False(t, ok)
	})

	t.Run("connection error", func(t *testing.T) {
		c, server := prepareCache(t, cache.Config{})
		server.Close()
		_, lease, ok := c.(cache.LeaseCache[testIndex, string, *testObject]).GetOrLease(ctx, testIndexID, "one")
		assert.False(t, ok)
		assert.Empty(t, lease)
	})

	t.Run("object which can't be decoded is replaced", func(t *testing.T) {
		c, server := prepareCache(t, cache.Config{})
		c.Set(ctx, object)
		objectID, err := server.Get("VERSION:0:one")
		require.NoError(t, err)
		server.HSet(objectID, "object", "~~~")

		leases := c.(cache.LeaseCache[testIndex, string, *testObject])
		_, lease, ok := leases.GetOrLease(ctx, testIndexID, "one")
		assert.False(t, ok)
		assert.Empty(t, lease)
		leases.SetWithLease(ctx, object, getLease(t, leases))
		_, ok = c.Get(ctx, testIndexID, "one")
		assert.True(t, ok)
	})
}
