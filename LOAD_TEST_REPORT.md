# Local load and concurrency

The authenticated waiter endpoint received one concurrent wave per row from Supertest using one token, one restaurant and separate requests. These are concurrent clients sharing the same account. No hosted target received traffic from this load test.

| Concurrent | Before p50 / p95 / p99 ms | Final p50 / p95 / p99 ms | Final requests/s | Errors | Node CPU ms | RSS after MB |
|---:|---|---|---:|---:|---:|---:|
| 1 (20 reads) | 8.44 / 10.70 / 10.80 | 15.87 / 20.04 / 20.45 | 61 | 0 | 204 | 127 |
| 10 | 59.05 / 233.99 / 233.99 | 53.66 / 354.54 / 354.54 | 28 | 0 | 94 | 134 |
| 50 | 174.06 / 223.47 / 224.30 | 201.95 / 248.26 / 252.32 | 198 | 0 | 406 | 137 |
| 100 | 485.21 / 603.20 / 606.97 | 417.42 / 512.90 / 517.81 | 192 | 0 | 516 | 147 |

Baseline throughput for 10/50/100 was 43/222/164 requests per second. First repeat p95 was 350.48/362.92/604.81 ms. Warm connections for all concurrent slots were not guaranteed. Per-wave Node CPU includes the test client. RSS rose during the run. This is insufficient to rule out a leak. A sustained multi-tenant soak, pool utilization sampling and independent load generator remain required. The single-origin harness would hit the existing 300 requests/minute limit at 500. No rate limits were disabled. No 500-client claim.

The final request-to-staff event times were 36.65, 24.99, 13.65, 77.87, 25.63, 16.52, 28.99 and 17.61 ms. Reconnecting, joining and requesting the floor returned AVAILABLE. No production cross-instance delivery or adapter outage was tested. Cache hit rates are not meaningful with Redis disabled. See PERFORMANCE_AUDIT.md for actual DNS and read-only network timings.
