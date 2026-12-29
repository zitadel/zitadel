package eventstore

import (
	"testing"

	"github.com/shopspring/decimal"
	"github.com/stretchr/testify/assert"
)

func TestIsAfter(t *testing.T) {
	at := func(position int64, inTxOrder uint32) Event {
		return &BaseEvent{Pos: decimal.NewFromInt(position), InTx: inTxOrder}
	}
	tests := []struct {
		name         string
		event, other Event
		want         bool
	}{
		{"higher position", at(2, 1), at(1, 5), true},
		{"lower position", at(1, 5), at(2, 1), false},
		{"same position, higher in_tx_order", at(1, 2), at(1, 1), true},
		{"same position, lower in_tx_order", at(1, 1), at(1, 2), false},
		{"same position and in_tx_order", at(1, 1), at(1, 1), false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.want, IsAfter(tt.event, tt.other))
		})
	}
}
