package instancepurge

import "time"

type Config struct {
	// Enabled starts the worker which erases the data of instances whose purge was requested.
	Enabled bool
	// Interval at which the worker checks for requested purges, as cron expression (e.g. "@every 1m").
	Interval string
	// BatchSize is the maximum number of rows deleted per table in a single statement.
	BatchSize int
	// BatchPause is the pause between two delete statements to reduce the load on the database.
	BatchPause time.Duration
	// HandlerCatchUpTimeout is the maximum time to wait for all handlers to process the removal of an instance.
	// Handlers which do not subscribe to the instance removed event never catch up,
	// so after this timeout the purge continues and logs the lagging handlers.
	HandlerCatchUpTimeout time.Duration
	// MaxAttempts of a single purge run before it is discarded. The next scheduled run picks up remaining purges.
	MaxAttempts uint8
}
