import { useId, useState } from 'react';
import {
  RI_POLARITIES,
  buildRiDetailsCsv,
  filterRiRecords,
  formatPolarRiSummary,
  groupRiRecords,
} from '../../lib/retentionIndex.js';
import './RetentionIndexEvidence.css';

const CLASS_LABELS = {
  polar: ['标准极性（Standard polar）', 'Standard polar'],
  nonpolar: ['标准非极性（Standard non-polar）', 'Standard non-polar'],
  semi_nonpolar: ['半标准非极性（Semi-standard non-polar）', 'Semi-standard non-polar'],
  unclassified: ['未分类', 'Unclassified'],
};
const defaultView = cas => ({ cas, dimension: 'polarity', polarity: 'polar', columnKey: 'all', limit: 25 });
const classLabel = (key, isEnglish) => CLASS_LABELS[key]?.[isEnglish ? 1 : 0] || key;
const missing = isEnglish => isEnglish ? 'Not stated' : '未说明';

function SourceRecord({ record, profile, isEnglish }) {
  return (
    <details className="ri-evidence__record-details">
      <summary>{isEnglish ? 'Original record and conditions' : '原始记录与条件'}</summary>
      <dl>
        {[
          [isEnglish ? 'Original RI text' : '原始 RI 文本', record.ri === '' ? (isEnglish ? 'Blank source field' : '来源字段为空') : record.ri],
          ['CAS', record.cas],
          [isEnglish ? 'Original CAS text' : '来源 CAS 原文', record.casOriginal ?? record.cas],
          [isEnglish ? 'Native RI identifier' : '原生 RI 标识', record.riId],
          [isEnglish ? 'Source name' : '来源名称', record.name],
          [isEnglish ? 'Source formula' : '来源分子式', record.formula],
          [isEnglish ? 'Source class' : '源分类原文', record.columnClass],
          [isEnglish ? 'Stationary phase (source)' : '固定相原文', record.stationaryPhase],
          [isEnglish ? 'Mapped column group' : '映射柱组', record.columnGroup],
          [isEnglish ? 'Column format (source)' : '柱格式原文', record.columnFormat],
          [isEnglish ? 'Original source offset' : '原始来源偏移', record.sourceOffset],
          [isEnglish ? 'Source input index' : '来源输入索引', record.sourceInput],
          [isEnglish ? 'Source CSV row' : '来源 CSV 行号', record.sourceRow],
          [isEnglish ? 'Dataset version' : '数据集版本', profile.datasetVersion],
          [isEnglish ? 'Source' : '来源', profile.sourceLabel],
        ].map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value === '' || value == null ? missing(isEnglish) : String(value)}</dd></div>)}
      </dl>
      <strong>{isEnglish ? 'Original condition fields (order retained; positions are not interpreted)' : '原始条件字段（顺序保留；不猜测字段含义）'}</strong>
      {record.conditionsRaw?.length ? (
        <ol>{record.conditionsRaw.map((field, index) => <li key={index}><code>{field === '' ? (isEnglish ? '(blank field)' : '（空字段）') : field}</code></li>)}</ol>
      ) : <p>{isEnglish ? 'No source condition fields were reported.' : '来源未提供条件字段。'}</p>}
    </details>
  );
}

function RetentionIndexEvidenceBody({ profile, isEnglish }) {
  const cas = profile?.cas || '';
  const [view, setView] = useState(() => defaultView(cas));
  const selection = view.cas === cas ? view : defaultView(cas);
  const [downloadError, setDownloadError] = useState({ cas: '', message: '' });
  const headingId = useId();
  const receivedStatus = profile?.status || 'not_requested';
  const known = receivedStatus === 'ready' || receivedStatus === 'no_data';
  const invalidOwnership = known && (!Array.isArray(profile?.records) || profile.records.some(record => !record || record.cas !== cas));
  const status = invalidOwnership ? 'failed' : receivedStatus;
  const records = known && !invalidOwnership ? profile.records : [];
  const filtered = filterRiRecords(records, { polarity: selection.polarity, columnKey: selection.dimension === 'column' ? selection.columnKey : 'all' });
  const visibleGroups = groupRiRecords(filtered.slice(0, selection.limit), selection.dimension);
  const columnGroups = groupRiRecords(records, 'column');
  const ready = status === 'ready' || status === 'no_data';

  const change = patch => setView(current => ({ ...(current.cas === cas ? current : defaultView(cas)), ...patch, limit: 25 }));
  const loadMore = () => setView(current => ({ ...(current.cas === cas ? current : defaultView(cas)), limit: selection.limit + 25 }));
  const download = () => {
    let url;
    try {
      const csv = buildRiDetailsCsv(filtered.length ? [{ ...profile, status: 'ready', records: filtered }] : []);
      url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `ri-${cas.replace(/[^0-9-]/g, '') || 'records'}-current-filter.csv`;
      document.body.append(anchor);
      try { anchor.click(); } finally { anchor.remove(); }
      setDownloadError({ cas, message: '' });
    } catch {
      setDownloadError({ cas, message: isEnglish ? 'The filtered RI download could not be prepared.' : '当前筛选 RI 下载准备失败。' });
    } finally { if (url) setTimeout(() => URL.revokeObjectURL(url), 0); }
  };

  const stateMessage = invalidOwnership
    ? (isEnglish ? 'RI identity validation failed. Mismatched records were not displayed.' : 'RI 身份校验失败，未显示身份不一致的记录。')
    : {
      loading: isEnglish ? 'Loading exact-CAS RI source records…' : '正在按精确 CAS 载入 RI 来源记录…',
      failed: isEnglish ? 'RI records could not be loaded. This is not evidence that no records exist.' : 'RI 来源记录载入失败，不代表该化合物没有记录。',
      no_data: isEnglish ? 'The dataset was checked; no exact-CAS RI records were found.' : '已检查此数据集，未找到该精确 CAS 的 RI 记录。',
      not_requested: isEnglish ? 'RI records have not been requested.' : '尚未请求 RI 来源记录。',
    }[status];

  return (
    <section className="ri-evidence" data-status={status} aria-labelledby={headingId}>
      <header className="ri-evidence__header">
        <div><h4 id={headingId}>{isEnglish ? 'Retention index source records' : '保留指数来源记录'}</h4><p>CAS: {cas || missing(isEnglish)}</p></div>
        {profile?.datasetVersion && <code>{profile.datasetVersion}</code>}
      </header>
      <p className="ri-evidence__notice">{isEnglish
        ? 'User-separated source records, not an official NIST curated standard. Source classes are retained, not inferred from stationary-phase chemistry. No experimental conditions are merged; values are not averaged.'
        : '以下为用户分离的来源记录，不是 NIST 官方精选标准。沿用源分类，不凭固定相名称推断化学极性。不合并实验条件，不求均值。'}</p>
      {profile?.sourceLabel && <p className="ri-evidence__source">{profile.sourceLabel}</p>}
      {profile?.sourceRightsNote && <p className="ri-evidence__rights">{profile.sourceRightsNote}</p>}
      {stateMessage && <p className="ri-evidence__status" role="status">{stateMessage}</p>}

      {ready && <>
        <div className="ri-evidence__polar-summary">
          <strong>{isEnglish ? 'Polar RI summary (individual records, not a mean)' : '极性 RI 摘要（逐条，非均值）'}</strong>
          <p>{formatPolarRiSummary(records, isEnglish)}</p>
        </div>
        <div className="ri-evidence__controls">
          <div className="ri-evidence__button-group" role="group" aria-label={isEnglish ? 'RI grouping dimension' : 'RI 分组维度'}>
            <button type="button" aria-pressed={selection.dimension === 'polarity'} onClick={() => change({ dimension: 'polarity', columnKey: 'all' })}>{isEnglish ? 'By source polarity class' : '按源极性分类'}</button>
            <button type="button" aria-pressed={selection.dimension === 'column'} onClick={() => change({ dimension: 'column', columnKey: 'all' })}>{isEnglish ? 'By stationary phase / column' : '按具体固定相／柱组'}</button>
          </div>
          <div className="ri-evidence__button-group" role="group" aria-label={isEnglish ? 'Source class filter' : '源分类筛选'}>
            {['all', ...RI_POLARITIES].map(polarity => <button key={polarity} type="button" aria-pressed={selection.polarity === polarity} onClick={() => change({ polarity })}>
              {polarity === 'all' ? (isEnglish ? 'All source classes' : '全部源分类') : classLabel(polarity, isEnglish)}
              <span> ({polarity === 'all' ? records.length : records.filter(record => record.polarity === polarity).length})</span>
            </button>)}
          </div>
          {selection.dimension === 'column' && <label className="ri-evidence__column-filter">
            <span>{isEnglish ? 'Stationary phase / column group' : '固定相／柱组'}</span>
            <select value={selection.columnKey} onChange={event => change({ columnKey: event.target.value })}>
              <option value="all">{isEnglish ? 'All stationary phases / columns' : '全部固定相／柱组'}</option>
              {columnGroups.map(group => <option key={group.key} value={group.key}>{group.label || (isEnglish ? 'Stationary phase not stated' : '固定相未说明')}</option>)}
            </select>
          </label>}
        </div>
        <p className="ri-evidence__filter-note">{isEnglish
          ? `Current filter: ${selection.polarity === 'all' ? 'all source classes' : classLabel(selection.polarity, true)}; ${filtered.length} of ${records.length} source records. The column view retains this source-class filter and starts with all phases.`
          : `当前筛选：${selection.polarity === 'all' ? '全部源分类' : classLabel(selection.polarity, false)}；${filtered.length} / ${records.length} 条来源记录。固定相视图保留此源分类筛选，切换维度时默认全部固定相。`}</p>
        {filtered.length ? <div className="ri-evidence__table-scroll" tabIndex={0} role="region" aria-label={isEnglish ? 'Scrollable RI source table' : '可滚动 RI 来源表'}>
          <table>
            <caption>{isEnglish ? `Current filter: showing ${Math.min(selection.limit, filtered.length)} of ${filtered.length} records; each RI is a source record.` : `当前筛选显示 ${Math.min(selection.limit, filtered.length)} / ${filtered.length} 条；每个 RI 均为独立来源记录。`}</caption>
            <thead><tr>
              <th scope="col">RI</th><th scope="col">{isEnglish ? 'Source class' : '源分类原文'}</th>
              <th scope="col">{isEnglish ? 'Column group / original phase' : '柱组／固定相原文'}</th>
              <th scope="col">{isEnglish ? 'Column format' : '柱格式'}</th><th scope="col">{isEnglish ? 'Source details' : '来源详情'}</th>
            </tr></thead>
            {visibleGroups.map(group => <tbody key={group.key}>
              <tr className="ri-evidence__group-row"><th colSpan={5} scope="rowgroup">{selection.dimension === 'polarity' ? classLabel(group.key, isEnglish) : group.label || (isEnglish ? 'Stationary phase not stated' : '固定相未说明')}</th></tr>
              {group.records.map((record, index) => <tr key={`${record.id}:${index}`}>
                <td className="ri-evidence__value">{typeof record.ri === 'string' && record.ri.trim() ? record.ri : (isEnglish ? 'RI not reported' : 'RI 未报告')}</td>
                <td>{record.columnClass || missing(isEnglish)}<small>{classLabel(record.polarity, isEnglish)}</small></td>
                <td><strong>{record.columnGroup || missing(isEnglish)}</strong><small>{record.stationaryPhase || missing(isEnglish)}</small></td>
                <td>{record.columnFormat || missing(isEnglish)}</td>
                <td><SourceRecord record={record} profile={profile} isEnglish={isEnglish} /></td>
              </tr>)}
            </tbody>)}
          </table>
        </div> : <p className="ri-evidence__empty" role="status">{isEnglish ? 'No records match the current RI filter. Other classes are not substituted.' : '当前 RI 筛选没有记录，不会用其他分类替代。'}</p>}
        <div className="ri-evidence__actions">
          {filtered.length > selection.limit && <button type="button" onClick={loadMore}>{isEnglish ? 'Show 25 more RI records' : '再显示 25 条 RI 记录'}</button>}
          <button type="button" onClick={download}>{isEnglish ? 'Download current filtered RI CSV' : '下载当前筛选 RI CSV'} ({filtered.length})</button>
        </div>
        <p className="ri-evidence__export-note">{isEnglish ? 'This download includes every record in the current RI filter, not just the visible 25, and is not the all-search-compounds export.' : '此下载包含当前 RI 筛选的全部记录，不限于当前可见的 25 条，也不等同于全部检索化合物导出。'}</p>
      </>}
      {downloadError.cas === cas && downloadError.message && <p role="alert">{downloadError.message}</p>}
    </section>
  );
}

// A→B→A must reset to polar too, rather than reviving A's previous filter state.
export default function RetentionIndexEvidence({ profile, isEnglish = false }) {
  return <RetentionIndexEvidenceBody key={profile?.cas || 'not_requested'} profile={profile} isEnglish={isEnglish} />;
}
