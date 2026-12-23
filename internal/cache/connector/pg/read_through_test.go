package pg

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/cache"
	"github.com/zitadel/zitadel/internal/database/postgres"
)

// sharedIndex starts at 1, because the database rejects 0 as index ID.
type sharedIndex int

const (
	sharedIndexID sharedIndex = iota + 1
	sharedIndexName
)

type sharedObject struct {
	ID   string
	Name []string
}

func (o *sharedObject) Keys(index sharedIndex) []string {
	switch index {
	case sharedIndexID:
		return []string{o.ID}
	case sharedIndexName:
		return o.Name
	default:
		return nil
	}
}

type sharedReadThrough = cache.ReadThrough[sharedIndex, string, *sharedObject]

// startDB starts a PostgreSQL server with the cache schema.
func startDB(t *testing.T) *pgxpool.Pool {
	t.Helper()
	config, cleanup := postgres.StartEmbedded()
	t.Cleanup(cleanup)

	pool, err := pgxpool.New(context.Background(), config.GetConnectionURL())
	require.NoError(t, err)
	t.Cleanup(pool.Close)
	schema, err := os.ReadFile("../../../../cmd/setup/34/34_cache_schema.sql")
	require.NoError(t, err)
	_, err = pool.Exec(context.Background(), string(schema))
	require.NoError(t, err)
	return pool
}

func newSharedCache(t *testing.T, pool PGXPool) cache.PrunerCache[sharedIndex, string, *sharedObject] {
	t.Helper()
	c, err := NewCache[sharedIndex, string, *sharedObject](context.Background(), cachePurpose, "VERSION", cache.Config{Log: testLogConfig}, []sharedIndex{sharedIndexID, sharedIndexName}, &Connector{PGXPool: pool})
	require.NoError(t, err)
	return c
}

// The tests share a server, because starting one takes several seconds.
func Test_pgCache_leases(t *testing.T) {
	pool := startDB(t)
	for name, test := range map[string]func(*testing.T, *pgxpool.Pool){
		"get or lease":                 testGetOrLease,
		"invalidated by other process": testInvalidatedByOtherProcess,
		"set before invalidate":        testSetBeforeInvalidate,
		"set during revoke":            testSetDuringRevoke,
	} {
		t.Run(name, func(t *testing.T) {
			require.NoError(t, newSharedCache(t, pool).Truncate(context.Background()))
			test(t, pool)
		})
	}
}

// An object changes and is invalidated by one process, while another process is still loading its previous version.
// The previous version must not be returned to later requests of any process.
func testInvalidatedByOtherProcess(t *testing.T, pool *pgxpool.Pool) {
	outdated := &sharedObject{ID: "one", Name: []string{"foo", "outdated"}}
	current := &sharedObject{ID: "one", Name: []string{"foo", "current"}}

	tests := []struct {
		name       string
		invalidate func(context.Context, *sharedReadThrough) error
	}{
		{
			name: "invalidate",
			invalidate: func(ctx context.Context, r *sharedReadThrough) error {
				return r.Invalidate(ctx, sharedIndexID, "one")
			},
		},
		{
			name: "truncate",
			invalidate: func(ctx context.Context, r *sharedReadThrough) error {
				return r.Truncate(ctx)
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx := context.Background()
			process1, process2 := cache.NewReadThrough(newSharedCache(t, pool)), cache.NewReadThrough(newSharedCache(t, pool))
			require.NoError(t, process1.Truncate(ctx))

			got, err := process1.Get(ctx, sharedIndexName, "foo", func(ctx context.Context) (*sharedObject, error) {
				// the outdated object was read, now it changes
				return outdated, tt.invalidate(ctx, process2)
			})
			require.NoError(t, err)
			assert.Equal(t, outdated, got)

			for _, process := range []*sharedReadThrough{process1, process2} {
				got, err = process.Get(ctx, sharedIndexName, "foo", func(context.Context) (*sharedObject, error) {
					return current, nil
				})
				require.NoError(t, err)
				assert.Equal(t, current, got, "outdated object is still returned")
			}
		})
	}
}

// useTx makes the cache of a process use a transaction, so its statements stay pending until the commit.
func useTx(t *testing.T, pool *pgxpool.Pool, c cache.Cache[sharedIndex, string, *sharedObject]) pgx.Tx {
	t.Helper()
	tx, err := pool.Begin(context.Background())
	require.NoError(t, err)
	t.Cleanup(func() { _ = tx.Rollback(context.Background()) })
	c.(*pgCache[sharedIndex, string, *sharedObject]).connector = &Connector{PGXPool: tx}
	return tx
}

// requireBlocked waits until a statement of another connection waits for a lock.
func requireBlocked(t *testing.T, pool *pgxpool.Pool) {
	t.Helper()
	require.Eventually(t, func() bool {
		var blocked bool
		err := pool.QueryRow(context.Background(), "select exists (select from pg_stat_activity where wait_event_type = 'Lock')").Scan(&blocked)
		return err == nil && blocked
	}, 10*time.Second, 10*time.Millisecond)
}

// The invalidation starts while the outdated object is being set, but isn't visible to other transactions yet.
func testSetBeforeInvalidate(t *testing.T, pool *pgxpool.Pool) {
	tests := []struct {
		name       string
		invalidate func(context.Context, cache.Cache[sharedIndex, string, *sharedObject]) error
	}{
		{
			name: "invalidate",
			invalidate: func(ctx context.Context, c cache.Cache[sharedIndex, string, *sharedObject]) error {
				return c.Invalidate(ctx, sharedIndexID, "one")
			},
		},
		{
			name: "truncate",
			invalidate: func(ctx context.Context, c cache.Cache[sharedIndex, string, *sharedObject]) error {
				return c.Truncate(ctx)
			},
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx := context.Background()
			process1, process2 := newSharedCache(t, pool), newSharedCache(t, pool)
			leases := process1.(cache.LeaseCache[sharedIndex, string, *sharedObject])
			_, lease, ok := leases.GetOrLease(ctx, sharedIndexName, "foo")
			require.False(t, ok)
			require.NotEmpty(t, lease)

			tx := useTx(t, pool, process1)
			leases.SetWithLease(ctx, &sharedObject{ID: "one", Name: []string{"foo"}}, lease)
			_, ok = process1.Get(ctx, sharedIndexName, "foo")
			require.True(t, ok, "object must be set in the transaction")
			invalidated := make(chan error, 1)
			go func() { invalidated <- tt.invalidate(ctx, process2) }()
			requireBlocked(t, pool)
			require.NoError(t, tx.Commit(ctx))
			require.NoError(t, <-invalidated)

			_, ok = process2.Get(ctx, sharedIndexName, "foo")
			assert.False(t, ok, "outdated object is still returned")
		})
	}
}

// The outdated object is set while the invalidation is revoking the lease.
func testSetDuringRevoke(t *testing.T, pool *pgxpool.Pool) {
	ctx := context.Background()
	process1, process2 := newSharedCache(t, pool), newSharedCache(t, pool)
	leases := process1.(cache.LeaseCache[sharedIndex, string, *sharedObject])
	_, lease, ok := leases.GetOrLease(ctx, sharedIndexName, "foo")
	require.False(t, ok)
	require.NotEmpty(t, lease)

	tx := useTx(t, pool, process2)
	require.NoError(t, process2.Invalidate(ctx, sharedIndexID, "one"))
	set := make(chan struct{})
	go func() {
		defer close(set)
		leases.SetWithLease(ctx, &sharedObject{ID: "one", Name: []string{"foo"}}, lease)
	}()
	requireBlocked(t, pool)
	require.NoError(t, tx.Commit(ctx))
	<-set

	_, ok = process1.Get(ctx, sharedIndexName, "foo")
	assert.False(t, ok, "outdated object is still returned")
}

// The lease is shared by all processes until it is revoked, no matter by which statement.
func testGetOrLease(t *testing.T, pool *pgxpool.Pool) {
	ctx := context.Background()
	process1, process2 := newSharedCache(t, pool), newSharedCache(t, pool)
	getLease := func(c cache.Cache[sharedIndex, string, *sharedObject]) cache.Lease {
		_, lease, ok := c.(cache.LeaseCache[sharedIndex, string, *sharedObject]).GetOrLease(ctx, sharedIndexID, "one")
		require.False(t, ok)
		require.NotEmpty(t, lease)
		return lease
	}

	lease := getLease(process1)
	assert.Equal(t, lease, getLease(process2))
	for _, revoke := range []func() error{
		func() error { return process2.Invalidate(ctx, sharedIndexID, "other") },
		func() error { return process2.Truncate(ctx) },
		func() error { return process2.Prune(ctx) },
	} {
		require.NoError(t, revoke())
		process1.(cache.LeaseCache[sharedIndex, string, *sharedObject]).SetWithLease(ctx, &sharedObject{ID: "one"}, lease)
		next := getLease(process1)
		assert.NotEqual(t, lease, next)
		lease = next
	}

	want := &sharedObject{ID: "one", Name: []string{"foo"}}
	process1.(cache.LeaseCache[sharedIndex, string, *sharedObject]).SetWithLease(ctx, want, lease)
	got, ok := process2.Get(ctx, sharedIndexName, "foo")
	require.True(t, ok)
	assert.Equal(t, want, got)
}
