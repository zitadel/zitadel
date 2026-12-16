package handler

import (
	"testing"

	"github.com/DATA-DOG/go-sqlmock"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/zitadel/zitadel/internal/api/authz"
	"github.com/zitadel/zitadel/internal/eventstore"
)

// TestHandler_processEvents_withoutEvents makes sure an iteration without events
// only updates a stored state and does not create one,
// so that triggering a handler for an instance without events (e.g. a purged instance) leaves no state behind.
func TestHandler_processEvents_withoutEvents(t *testing.T) {
	noEvents := filterStore{filter: func() ([]eventstore.Event, error) { return nil, nil }}

	t.Run("no stored state, nothing is written", func(t *testing.T) {
		h := new(Handler)
		mock, _ := setupProcessEvents(t, h, panickingProjection(), noEvents)
		expectLockedTx(mock)
		mock.ExpectCommit()

		_, err := h.processEvents(authz.WithInstanceID(t.Context(), "instance-1"), new(triggerConfig))
		require.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet(), "no state must be inserted")
	})

	t.Run("stored state, state is updated", func(t *testing.T) {
		h := new(Handler)
		mock, _ := setupProcessEvents(t, h, panickingProjection(), noEvents)
		mock.ExpectBegin()
		mock.ExpectQuery("pg_try_advisory_xact_lock").WillReturnRows(sqlmock.NewRows([]string{"locked"}).AddRow(true))
		mock.ExpectQuery("projections.current_states").WillReturnRows(
			sqlmock.NewRows([]string{"aggregate_id", "aggregate_type", "sequence", "event_date", "position", "filter_offset", "in_tx_order"}).
				AddRow("user-1", "user", int64(1), nil, "42", int64(1), nil),
		)
		mock.ExpectExec("INSERT INTO projections.current_states").WillReturnResult(sqlmock.NewResult(0, 1))
		mock.ExpectCommit()

		_, err := h.processEvents(authz.WithInstanceID(t.Context(), "instance-1"), new(triggerConfig))
		require.NoError(t, err)
		assert.NoError(t, mock.ExpectationsWereMet(), "the stored state must be updated")
	})
}
