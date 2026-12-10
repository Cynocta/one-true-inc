-- Latencias y resultados por escenario
select esc, count(*) as n, round(count(*) filter (where code = 'ok') * 100.0 / count(*), 1) as pct_ok,
       string_agg(distinct code, ',') filter (where code <> 'ok') as errores,
       round(percentile_cont(0.5) within group (order by ms)::numeric, 1) as p50_ms,
       round(percentile_cont(0.95) within group (order by ms)::numeric, 1) as p95_ms,
       round(percentile_cont(0.99) within group (order by ms)::numeric, 1) as p99_ms,
       round(max(ms), 1) as max_ms,
       round(count(*) / greatest(extract(epoch from max(at) - min(at)), 0.001), 0) as por_seg
from carga_res group by esc order by min(at);
