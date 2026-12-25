/** Side panel tabs "checks" and "packs", and the empty state. */
import { useEffect, useState } from 'preact/hooks';
import type { PackRunInfo, SystemModel } from '../../../src/system/types';
import { copyText } from '../components/CopyButton';
import { PACK_GUIDE, many } from '../util';
import { EditorLink, likeButton } from './bits';
import { formatReport, mapLine, unconnected, type CheckItem, type CheckReport } from './checks';
import { Turn } from '../frame/icons';

const SOURCE: Record<string, string> = { builtin: 'built in' };

/** `one`: on the page of a pack, whose heading is its name. */
export function PackList({ packs, root, one }: { packs: readonly PackRunInfo[]; root: string; one?: boolean }) {
  const rank = (p: PackRunInfo) => (p.error ? 0 : p.applied ? 1 : 2);
  const sorted = [...packs].sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  if (!sorted.length) return <div class="sv-none sv-pad">no pack information in this model</div>;
  return (
    <div class="sv-packs">
      {sorted.map((p) => (
        <div key={`${p.name}:${p.origin ?? ''}`} class={`sv-pack${p.applied ? '' : ' sv-pack-off'}${p.error ? ' sv-pack-err' : ''}`}>
          <div class="sv-pack-h">
            <span class="sv-pack-mark">{p.error ? '✗' : p.applied ? '✓' : '·'}</span>
            {one ? null : <b>{p.name}</b>}
            {p.version ? <span class="sv-dim">{p.version}</span> : null}
            <span class="sv-chip">{SOURCE[p.source] ?? p.source}</span>
            <span class="sv-grow" />
            <span class="sv-dim">{p.applied ? 'applied' : 'not applied'}</span>
          </div>
          {p.description ? <div class="sv-pack-desc">{p.description}</div> : null}
          {p.reason ? <div class="sv-pack-reason">{p.reason}</div> : null}
          {p.applied ? (
            <div class="sv-dim">
              {many(p.nodes, 'part')}, {many(p.links, 'link')}, {many(p.issues, 'problem')}{p.ms !== undefined ? `, ${p.ms} ms` : ''}
            </div>
          ) : null}
          {p.origin ? (
            <div class="sv-where">
              <code>{p.origin}</code>
              {/* an installed pack's origin is "<kit>/<pack>", not a file of the project */}
              {p.source === 'installed' ? null : <EditorLink root={root} file={p.origin} />}
            </div>
          ) : null}
          {p.error ? <pre class="sv-pack-error">{p.error}</pre> : null}
        </div>
      ))}
    </div>
  );
}

const OUTCOME_MARK = { pass: '✓', fail: '✗', warn: '!', skip: '–' } as const;

export function ChecksPanel({
  model,
  report,
  onNode,
  onLink,
}: {
  model: SystemModel;
  report: CheckReport;
  onNode: (id: string) => void;
  onLink: (id: string) => void;
}) {
  const [showIsolated, setShowIsolated] = useState(false);
  const [copied, setCopied] = useState('');
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const row = (it: CheckItem) => {
    const clickable = !!(it.link || it.node);
    return (
      <div key={it.id} class={`sv-check sv-check-${it.outcome}`}>
        <div
          class={`sv-check-h${clickable ? ' sv-clickable' : ''}`}
          {...(clickable ? likeButton(() => (it.link ? onLink(it.link) : onNode(it.node!))) : {})}
        >
          <span class="sv-check-mark">{OUTCOME_MARK[it.outcome]}</span>
          <span class="sv-check-title">{it.title}</span>
        </div>
        {it.detail ? <div class="sv-check-detail">{it.detail}</div> : null}
        {it.where ? (
          <div class="sv-check-detail sv-where">
            <code>
              {it.where.file}
              {it.where.line ? `:${it.where.line}` : ''}
            </code>
            <EditorLink root={model.root} file={it.where.file} line={it.where.line} />
          </div>
        ) : null}
      </div>
    );
  };
  const copy = async () => setCopied((await copyText(formatReport(report))) ? 'Copied' : 'Could not copy');
  return (
    <div class="sv-checks">
      <div class="sv-dh">
        <div class="sv-title">
          <span class={`sv-verdict sv-verdict-${report.verdict}`}>{report.verdict === 'none' ? 'nothing checked' : report.verdict}</span>
          <span class="sv-dim">
            {report.counts.pass} pass · {report.counts.fail} fail · {report.counts.warn} warn
          </span>
          <span class="sv-grow" />
          <button class="btn btn-xs" onClick={() => void copy()} aria-live="polite">
            {copied || 'Copy'}
          </button>
        </div>
        <div class="sv-sub">{mapLine(report.map)}</div>
      </div>
      {report.items.map(row)}
      {report.isolated.length ? (
        <>
          <button class="sv-more" onClick={() => setShowIsolated(!showIsolated)}>
            <Turn open={showIsolated} /> {unconnected(report.isolated.length)}
          </button>
          {showIsolated ? report.isolated.map(row) : null}
        </>
      ) : null}
    </div>
  );
}

/** No pack produced anything: say what packs are and what to do next. */
export function EmptyState({ model }: { model: SystemModel }) {
  const applied = model.packs.filter((p) => p.applied);
  const failed = model.packs.filter((p) => p.error);
  return (
    <div class="sv-empty">
      <h2>{applied.length ? 'The packs found nothing to draw' : 'No pack fits this project'}</h2>
      <p>
        The System view shows how a codebase runs and connects: services, apps, functions, endpoints, screens, data objects and external
        services. That model comes from <b>packs</b>. A pack describes one framework, library or platform (Docker Compose, Expo Router, Next,
        Astro, HTTP and SDK calls, ...) and ties every connection to a file and line.
      </p>
      <p>
        Run <code>lay packs</code> to see why each pack did or did not apply. To describe your own stack, write a pack (a JS module or a JSON
        file in <code>lay-packs/</code>):{' '}
        <a href={PACK_GUIDE} target="_blank" rel="noreferrer">
          how to write a pack
        </a>
        .
      </p>
      {failed.length ? <p class="sv-errtext">{many(failed.length, 'pack')} failed, see below.</p> : null}
      {model.packs.length ? <PackList packs={model.packs} root={model.root} /> : null}
    </div>
  );
}
