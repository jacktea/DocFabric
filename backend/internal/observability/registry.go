package observability

import (
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
)

// NewRegistry returns an isolated registry carrying the standard Go runtime
// and process collectors. Each application process owns one registry so tests
// and multiple runtime instances never collide on global registration.
func NewRegistry() *prometheus.Registry {
	reg := prometheus.NewRegistry()
	reg.MustRegister(
		collectors.NewGoCollector(),
		collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}),
	)
	return reg
}

// DBPoolStat is the scrape-time snapshot of pgxpool.Stat() exposed under
// namespace_db_pool_* gauges.
type DBPoolStat struct {
	TotalConns      int32
	AcquiredConns   int32
	IdleConns       int32
	MaxConns        int32
	AcquireDuration time.Duration
}

type dbPoolCollector struct {
	stat  func() DBPoolStat
	descs map[string]*prometheus.Desc
}

// NewDBPoolCollector exposes the five pgxpool gauges listed in Spec §4.2 with
// exact names namespace_db_pool_total_conns, _acquired_conns, _idle_conns,
// _max_conns and _acquire_duration_seconds.
func NewDBPoolCollector(namespace string, stat func() DBPoolStat) prometheus.Collector {
	desc := func(suffix, help string) *prometheus.Desc {
		return prometheus.NewDesc(namespace+"_"+suffix, help, nil, nil)
	}
	return &dbPoolCollector{
		stat: stat,
		descs: map[string]*prometheus.Desc{
			"total":    desc("db_pool_total_conns", "Total PostgreSQL connections in the pgxpool."),
			"acquired": desc("db_pool_acquired_conns", "Currently acquired PostgreSQL connections."),
			"idle":     desc("db_pool_idle_conns", "Currently idle PostgreSQL connections."),
			"max":      desc("db_pool_max_conns", "Configured maximum PostgreSQL connections."),
			"acquire":  desc("db_pool_acquire_duration_seconds", "Cumulative pgxpool connection acquire duration in seconds."),
		},
	}
}

func (c *dbPoolCollector) Describe(ch chan<- *prometheus.Desc) {
	for _, d := range c.descs {
		ch <- d
	}
}

func (c *dbPoolCollector) Collect(ch chan<- prometheus.Metric) {
	var stat DBPoolStat
	if c.stat != nil {
		stat = c.stat()
	}
	emit := func(desc *prometheus.Desc, value float64) {
		ch <- prometheus.MustNewConstMetric(desc, prometheus.GaugeValue, value)
	}
	emit(c.descs["total"], float64(stat.TotalConns))
	emit(c.descs["acquired"], float64(stat.AcquiredConns))
	emit(c.descs["idle"], float64(stat.IdleConns))
	emit(c.descs["max"], float64(stat.MaxConns))
	emit(c.descs["acquire"], stat.AcquireDuration.Seconds())
}
