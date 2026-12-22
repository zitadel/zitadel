package command

import (
	"context"

	"github.com/zitadel/zitadel/internal/cache"
	"github.com/zitadel/zitadel/internal/cache/connector"
)

type Caches struct {
	milestones *cache.ReadThrough[milestoneIndex, string, *MilestonesReached]
}

func startCaches(background context.Context, connectors connector.Connectors) (_ *Caches, err error) {
	caches := new(Caches)
	milestones, err := connector.StartCache[milestoneIndex, string, *MilestonesReached](background, []milestoneIndex{milestoneIndexInstanceID}, cache.PurposeMilestones, connectors.Config.Milestones, connectors)
	if err != nil {
		return nil, err
	}
	caches.milestones = cache.NewReadThrough(milestones)
	return caches, nil
}
