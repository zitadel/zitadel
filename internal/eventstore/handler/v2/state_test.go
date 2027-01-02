package handler

import (
	"context"
	"database/sql"
	"database/sql/driver"
	_ "embed"
	"errors"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/shopspring/decimal"
	"github.com/stretchr/testify/assert"

	"github.com/zitadel/zitadel/internal/api/authz"
	"github.com/zitadel/zitadel/internal/database/mock"
	"github.com/zitadel/zitadel/internal/eventstore"
	"github.com/zitadel/zitadel/internal/zerrors"
)

func TestHandler_updateLastUpdated(t *testing.T) {
	type fields struct {
		projection Projection
		mock       *mock.SQLMock
	}
	type args struct {
		updatedState *state
	}
	tests := []struct {
		name   string
		fields fields
		args   args
		isErr  func(t *testing.T, err error)
	}{
		{
			name: "update fails",
			fields: fields{
				projection: &projection{
					name: "instance",
				},
				mock: mock.NewSQLMock(t,
					mock.ExpectBegin(nil),
					mock.ExcpectExec(updateStateStmt,
						mock.WithExecErr(sql.ErrTxDone),
					),
				),
			},
			args: args{
				updatedState: &state{
					instanceID:     "instance",
					eventTimestamp: time.Now(),
					cursor:         eventstore.EventSortKey{Position: decimal.NewFromInt(42)},
				},
			},
			isErr: func(t *testing.T, err error) {
				if !errors.Is(err, sql.ErrTxDone) {
					t.Errorf("unexpected error, want: %v, got %v", sql.ErrTxDone, err)
				}
			},
		},
		{
			name: "no rows affected",
			fields: fields{
				projection: &projection{
					name: "instance",
				},
				mock: mock.NewSQLMock(t,
					mock.ExpectBegin(nil),
					mock.ExcpectExec(updateStateStmt,
						mock.WithExecNoRowsAffected(),
					),
				),
			},
			args: args{
				updatedState: &state{
					instanceID:     "instance",
					eventTimestamp: time.Now(),
					cursor:         eventstore.EventSortKey{Position: decimal.NewFromInt(42)},
				},
			},
			isErr: func(t *testing.T, err error) {
				if !errors.Is(err, zerrors.ThrowInternal(nil, "V2-FGEKi", "")) {
					t.Errorf("unexpected error, want: %v, got %v", sql.ErrTxDone, err)
				}
			},
		},
		{
			name: "success",
			fields: fields{
				projection: &projection{
					name: "projection",
				},
				mock: mock.NewSQLMock(t,
					mock.ExpectBegin(nil),
					mock.ExcpectExec(updateStateStmt,
						mock.WithExecArgs(
							"projection",
							"instance",
							"aggregate id",
							eventstore.AggregateType("aggregate type"),
							uint64(42),
							mock.AnyType[time.Time]{},
							decimal.NewFromInt(42),
							uint32(0),
							uint32(0),
						),
						mock.WithExecRowsAffected(1),
					),
				),
			},
			args: args{
				updatedState: &state{
					instanceID:     "instance",
					eventTimestamp: time.Now(),
					cursor: eventstore.EventSortKey{
						Position:      decimal.NewFromInt(42),
						AggregateType: "aggregate type",
						AggregateID:   "aggregate id",
						Sequence:      42,
					},
				},
			},
		},
	}
	for _, tt := range tests {
		if tt.isErr == nil {
			tt.isErr = func(t *testing.T, err error) {
				if err != nil {
					t.Error("expected no error got:", err)
				}
			}
		}
		t.Run(tt.name, func(t *testing.T) {
			tx, err := tt.fields.mock.DB.BeginTx(context.Background(), nil)
			if err != nil {
				t.Fatalf("unable to begin transaction: %v", err)
			}

			h := &Handler{
				projection:           tt.fields.projection,
				filterOffsetIsCursor: true,
			}
			err = h.setState(t.Context(), tx, tt.args.updatedState)

			tt.isErr(t, err)
			tt.fields.mock.Assert(t)
		})
	}
}

func TestHandler_currentState(t *testing.T) {
	testTime := time.Now()
	type fields struct {
		projection Projection
		mock       *mock.SQLMock
	}
	type args struct {
		ctx context.Context
	}
	type want struct {
		currentState *state
		isErr        func(t *testing.T, err error)
	}
	tests := []struct {
		name   string
		fields fields
		args   args
		want   want
	}{
		{
			name: "connection done",
			fields: fields{
				projection: &projection{
					name: "projection",
				},
				mock: mock.NewSQLMock(t,
					mock.ExpectBegin(nil),
					mock.ExpectQuery(currentStateStmt,
						mock.WithQueryArgs(
							"instance",
							"projection",
						),
						mock.WithQueryErr(sql.ErrConnDone),
					),
				),
			},
			args: args{
				ctx: authz.WithInstanceID(context.Background(), "instance"),
			},
			want: want{
				isErr: func(t *testing.T, err error) {
					if !errors.Is(err, sql.ErrConnDone) {
						t.Errorf("unexpected error, want: %v, got: %v", sql.ErrConnDone, err)
					}
				},
			},
		},
		{
			name: "state locked",
			fields: fields{
				projection: &projection{
					name: "projection",
				},
				mock: mock.NewSQLMock(t,
					mock.ExpectBegin(nil),
					mock.ExpectQuery(currentStateStmt,
						mock.WithQueryArgs(
							"instance",
							"projection",
						),
						mock.WithQueryErr(&pgconn.PgError{Code: "55P03"}),
					),
				),
			},
			args: args{
				ctx: authz.WithInstanceID(context.Background(), "instance"),
			},
			want: want{
				isErr: func(t *testing.T, err error) {
					pgErr := new(pgconn.PgError)
					if !errors.As(err, &pgErr) {
						t.Errorf("error should be PgErr but was %T", err)
						return
					}
					if pgErr.Code != "55P03" {
						t.Errorf("expected code 55P03 got: %s", pgErr.Code)
					}
				},
			},
		},
		{
			name: "success",
			fields: fields{
				projection: &projection{
					name: "projection",
				},
				mock: mock.NewSQLMock(t,
					mock.ExpectBegin(nil),
					mock.ExpectQuery(currentStateStmt,
						mock.WithQueryArgs(
							"instance",
							"projection",
						),
						mock.WithQueryResult(
							[]string{"aggregate_id", "aggregate_type", "event_sequence", "event_date", "position", "offset", "in_tx_order"},
							[][]driver.Value{
								{
									"aggregate id",
									"aggregate type",
									int64(42),
									testTime,
									decimal.NewFromInt(42).String(),
									uint16(10),
									nil,
								},
							},
						),
					),
				),
			},
			args: args{
				ctx: authz.WithInstanceID(context.Background(), "instance"),
			},
			want: want{
				currentState: &state{
					instanceID:     "instance",
					eventTimestamp: testTime,
					cursor: eventstore.EventSortKey{
						Position:      decimal.NewFromInt(42),
						InTxOrder:     10,
						InstanceID:    "instance",
						AggregateType: "aggregate type",
						AggregateID:   "aggregate id",
						Sequence:      42,
					},
					stored: true,
				},
			},
		},
	}
	for _, tt := range tests {
		if tt.want.isErr == nil {
			tt.want.isErr = func(t *testing.T, err error) {
				if err != nil {
					t.Error("expected no error got:", err)
				}
			}
		}
		t.Run(tt.name, func(t *testing.T) {
			h := &Handler{
				projection:           tt.fields.projection,
				filterOffsetIsCursor: true,
			}

			tx, err := tt.fields.mock.DB.BeginTx(context.Background(), nil)
			if err != nil {
				t.Fatalf("unable to begin transaction: %v", err)
			}

			gotCurrentState, err := h.currentState(tt.args.ctx, tx)

			tt.want.isErr(t, err)
			if !reflect.DeepEqual(gotCurrentState, tt.want.currentState) {
				t.Errorf("Handler.currentState() gotCurrentState = %v, want %v", gotCurrentState, tt.want.currentState)
			}
			tt.fields.mock.Assert(t)
		})
	}
}

func TestHandler_setState_offsetModeWritesCountAndOrdinal(t *testing.T) {
	sqlMock := mock.NewSQLMock(t,
		mock.ExpectBegin(nil),
		mock.ExcpectExec(updateStateStmt,
			mock.WithExecArgs(
				"projection",
				"instance",
				"aggregate id",
				eventstore.AggregateType("aggregate type"),
				uint64(42),
				mock.AnyType[time.Time]{},
				decimal.NewFromInt(42),
				uint32(3),
				uint32(9),
			),
			mock.WithExecRowsAffected(1),
		),
	)
	tx, err := sqlMock.DB.BeginTx(context.Background(), nil)
	if err != nil {
		t.Fatalf("unable to begin transaction: %v", err)
	}
	h := &Handler{
		projection: &projection{name: "projection"},
	}
	err = h.setState(t.Context(), tx, &state{
		instanceID:     "instance",
		eventTimestamp: time.Now(),
		offset:         3,
		inTxOrderSet:   true,
		cursor: eventstore.EventSortKey{
			Position:      decimal.NewFromInt(42),
			InTxOrder:     9,
			AggregateType: "aggregate type",
			AggregateID:   "aggregate id",
			Sequence:      42,
		},
	})
	if err != nil {
		t.Error("expected no error got:", err)
	}
	sqlMock.Assert(t)
}

func TestHandler_setState_offsetModeWritesZeroOrdinal(t *testing.T) {
	sqlMock := mock.NewSQLMock(t,
		mock.ExpectBegin(nil),
		mock.ExcpectExec(updateStateStmt,
			mock.WithExecArgs(
				"projection",
				"instance",
				"aggregate id",
				eventstore.AggregateType("aggregate type"),
				uint64(42),
				mock.AnyType[time.Time]{},
				decimal.NewFromInt(42),
				uint32(1),
				uint32(0),
			),
			mock.WithExecRowsAffected(1),
		),
	)
	tx, err := sqlMock.DB.BeginTx(context.Background(), nil)
	if err != nil {
		t.Fatalf("unable to begin transaction: %v", err)
	}
	h := &Handler{projection: &projection{name: "projection"}}
	err = h.setState(t.Context(), tx, &state{
		instanceID:     "instance",
		eventTimestamp: time.Now(),
		offset:         1,
		inTxOrderSet:   true,
		cursor: eventstore.EventSortKey{
			Position:      decimal.NewFromInt(42),
			InTxOrder:     0,
			AggregateType: "aggregate type",
			AggregateID:   "aggregate id",
			Sequence:      42,
		},
	})
	if err != nil {
		t.Error("expected no error got:", err)
	}
	sqlMock.Assert(t)
}

func TestStoredOffsets_zeroIsWrittenWhenSet(t *testing.T) {
	h := &Handler{}
	filterOffset, inTx := h.storedOffsets(&state{
		offset:       1,
		inTxOrderSet: true,
		cursor:       eventstore.EventSortKey{InTxOrder: 0},
	})
	assert.Equal(t, uint32(1), filterOffset)
	assert.Equal(t, uint32(0), inTx)

	_, inTx = h.storedOffsets(&state{offset: 1})
	assert.Nil(t, inTx)
}

func TestHandler_currentState_offsetMode(t *testing.T) {
	testTime := time.Now()
	t.Run("ordinal set uses new column", func(t *testing.T) {
		sqlMock := mock.NewSQLMock(t,
			mock.ExpectBegin(nil),
			mock.ExpectQuery(currentStateStmt,
				mock.WithQueryArgs("instance", "projection"),
				mock.WithQueryResult(
					[]string{"aggregate_id", "aggregate_type", "event_sequence", "event_date", "position", "offset", "in_tx_order"},
					[][]driver.Value{{
						"aggregate id",
						"aggregate type",
						int64(42),
						testTime,
						decimal.NewFromInt(42).String(),
						uint16(3),
						int64(9),
					}},
				),
			),
		)
		h := &Handler{projection: &projection{name: "projection"}}
		tx, err := sqlMock.DB.BeginTx(context.Background(), nil)
		if err != nil {
			t.Fatalf("unable to begin transaction: %v", err)
		}
		got, err := h.currentState(authz.WithInstanceID(context.Background(), "instance"), tx)
		if err != nil {
			t.Fatal(err)
		}
		want := &state{
			instanceID:     "instance",
			eventTimestamp: testTime,
			offset:         3,
			inTxOrderSet:   true,
			stored:         true,
			cursor: eventstore.EventSortKey{
				Position:      decimal.NewFromInt(42),
				InTxOrder:     9,
				InstanceID:    "instance",
				AggregateType: "aggregate type",
				AggregateID:   "aggregate id",
				Sequence:      42,
			},
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("Handler.currentState() got = %#v, want %#v", got, want)
		}
		sqlMock.Assert(t)
	})

	t.Run("null ordinal keeps OFFSET count", func(t *testing.T) {
		sqlMock := mock.NewSQLMock(t,
			mock.ExpectBegin(nil),
			mock.ExpectQuery(currentStateStmt,
				mock.WithQueryArgs("instance", "projection"),
				mock.WithQueryResult(
					[]string{"aggregate_id", "aggregate_type", "event_sequence", "event_date", "position", "offset", "in_tx_order"},
					[][]driver.Value{{
						"aggregate id",
						"aggregate type",
						int64(42),
						testTime,
						decimal.NewFromInt(42).String(),
						uint16(3),
						nil,
					}},
				),
			),
		)
		h := &Handler{projection: &projection{name: "projection"}}
		tx, err := sqlMock.DB.BeginTx(context.Background(), nil)
		if err != nil {
			t.Fatalf("unable to begin transaction: %v", err)
		}
		got, err := h.currentState(authz.WithInstanceID(context.Background(), "instance"), tx)
		if err != nil {
			t.Fatal(err)
		}
		if got.offset != 3 {
			t.Errorf("offset = %d, want 3", got.offset)
		}
		if got.inTxOrderSet {
			t.Error("inTxOrderSet should be false when in_tx_order is null")
		}
		if got.cursor.InTxOrder != 0 {
			t.Errorf("InTxOrder = %d, want 0", got.cursor.InTxOrder)
		}
		sqlMock.Assert(t)
	})

	t.Run("zero ordinal is set", func(t *testing.T) {
		sqlMock := mock.NewSQLMock(t,
			mock.ExpectBegin(nil),
			mock.ExpectQuery(currentStateStmt,
				mock.WithQueryArgs("instance", "projection"),
				mock.WithQueryResult(
					[]string{"aggregate_id", "aggregate_type", "event_sequence", "event_date", "position", "offset", "in_tx_order"},
					[][]driver.Value{{
						"aggregate id",
						"aggregate type",
						int64(42),
						testTime,
						decimal.NewFromInt(42).String(),
						uint16(3),
						int64(0),
					}},
				),
			),
		)
		h := &Handler{projection: &projection{name: "projection"}}
		tx, err := sqlMock.DB.BeginTx(context.Background(), nil)
		if err != nil {
			t.Fatalf("unable to begin transaction: %v", err)
		}
		got, err := h.currentState(authz.WithInstanceID(context.Background(), "instance"), tx)
		if err != nil {
			t.Fatal(err)
		}
		if !got.inTxOrderSet {
			t.Error("inTxOrderSet should be true when in_tx_order is 0")
		}
		if got.cursor.InTxOrder != 0 {
			t.Errorf("InTxOrder = %d, want 0", got.cursor.InTxOrder)
		}
		sqlMock.Assert(t)
	})
}
