#!/usr/bin/env node
// 合成闸组规程工具 CLI（不接真实设备）。
//   node src/cli.mjs compile [资料目录] [--point-table 文件]
//   node src/cli.mjs run      [资料目录] [--target group|serial] [--order east,west]
//   node src/cli.mjs ledger   [资料目录]
//   node src/cli.mjs explain  [资料目录]
// 默认输出 JSON；加 --text 输出中文可读摘要。

import { loadWorkshop, buildTimeline } from './workshop.mjs';
import { Interpreter } from './interpreter.mjs';
import { evaluateFromRecords } from './target.mjs';
import { Ledger } from './ledger.mjs';

function parseArgs(argv) {
  const positional = [];
  const flags = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--')) {
      const body = arg.slice(2);
      const eq = body.indexOf('=');
      if (eq >= 0) {
        flags.set(body.slice(0, eq), body.slice(eq + 1));
      } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        flags.set(body, argv[(i += 1)]);
      } else {
        flags.set(body, true);
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function asText(report) {
  return JSON.stringify(report, null, 2);
}

async function main() {
  const [, , command, ...rest] = process.argv;
  const { positional, flags } = parseArgs(rest);
  const folder = positional[0] ?? 'fixtures';
  const opts = {};
  if (flags.has('point-table')) opts.pointTablePath = flags.get('point-table');
  const workshop = await loadWorkshop(folder, opts);
  const { plan, records, pointTable } = workshop;

  let report;
  switch (command) {
    case 'compile':
      report = plan;
      break;

    case 'run': {
      const timeline = buildTimeline(records, pointTable);
      const interp = new Interpreter(plan);
      const sim = timeline.map((frame) => interp.step(frame.inputs));
      const targetKey = flags.get('target') ?? 'group';
      const order = flags.has('order') ? String(flags.get('order')).split(',') : null;
      const target = evaluateFromRecords(records, targetKey, order);
      report = {
        plant: plan.plant,
        target: targetKey,
        simulation: sim.map((r) => ({
          tick: r.tick,
          values: pointTable.decorate(r.values),
          branchActions: r.branchActions,
          waits: r.waits,
        })),
        targetEvaluation: target,
      };
      break;
    }

    case 'ledger': {
      const gates = [...new Set(records.records.map((r) => r.gate))].sort();
      const ledger = new Ledger({
        gates,
        confirmedBefore: records.confirmedBefore,
        interlock: records.interlock,
        flow: records.flow,
      });
      ledger.ingest(records.records);
      const until = Math.max(...records.records.map((r) => r.tick));
      // 依据目标计划下发意图，再由台账判定等待类型。
      ledger.dispatch(records.signals[1].tick,
        gates.filter((g) => records.plan.to[g] !== undefined)
          .map((g) => ({ gate: g, value: records.plan.to[g] })));
      report = ledger.replay(until);
      report.reissueNextTick = ledger.planNextTick(records.plan.to);
      break;
    }

    case 'explain': {
      report = {
        plant: plan.plant,
        externals: plan.externals,
        initials: plan.initials,
        sccs: plan.sccs,
        diagnostics: plan.diagnostics,
        legend: {
          semantic: '语言语义无法裁定（多不动点、守卫关闭无初值、环矛盾）',
          device: '设备转换尚未完成（ack 已到、confirmed 未到）',
          readback: '读回证据不足（外部输入或传感读数缺失）',
        },
      };
      break;
    }

    default:
      console.error('用法: cli.mjs <compile|run|ledger|explain> [资料目录] [--target ...] [--order ...] [--point-table ...] [--text]');
      process.exitCode = 1;
      return;
  }

  if (flags.has('text')) console.log(asText(report));
  else console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(`工具执行失败: ${err.message}`);
  process.exitCode = 1;
});
