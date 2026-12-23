import { useCallback, useEffect, useRef, useState } from "react";
import {
  fetchProject,
  fetchProjectVideos,
  fetchScanRunErrors,
  fetchScanRuns,
  scanProject,
  thumbnailUrl,
  type Project,
  type ScanError,
  type ScanResult,
  type ScanRun,
  type Video,
} from "../api";
import { formatBytes, formatDuration } from "../format";

interface Props {
  projectId: number;
  onBack: () => void;
  onOpenVideo: (videoId: number) => void;
}

const MAX_HISTORY = 5;
const MAX_ERRORS_SHOWN = 20;

function scanRunStatusBadge(status: string): { label: string; className: string } {
  if (status === "finished") {
    return { label: "成功", className: "scan-run-badge-success" };
  }
  if (status === "failed") {
    return { label: "失敗", className: "scan-run-badge-failed" };
  }
  return { label: "実行中", className: "scan-run-badge-pending" };
}

function formatScanRunTime(startedAt: string): string {
  const parsed = new Date(startedAt);
  if (Number.isNaN(parsed.getTime())) return startedAt;
  return parsed.toLocaleString("ja-JP");
}

function formatScanRunDuration(durationMs: number | null): string {
  if (durationMs == null) return "-";
  return formatDuration(durationMs / 1000);
}

function ScanRunSummary({ run }: { run: ScanRun }) {
  const badge = scanRunStatusBadge(run.status);
  return (
    <>
      <span className={`scan-run-badge ${badge.className}`}>{badge.label}</span>
      <span className="scan-run-time">{formatScanRunTime(run.started_at)}</span>
      <span className="scan-run-counts">
        追加 {run.added_count ?? 0} / 更新 {run.updated_count ?? 0} / missing{" "}
        {run.missing_count ?? 0} / skip {run.skipped_count ?? 0} / エラー{" "}
        {run.error_count ?? 0}
      </span>
      <span className="scan-run-duration">{formatScanRunDuration(run.duration_ms)}</span>
    </>
  );
}

function ScanRunErrorDetail({
  run,
  loading,
  errors,
}: {
  run: ScanRun;
  loading: boolean;
  errors: ScanError[] | "error" | undefined;
}) {
  if ((run.error_count ?? 0) === 0) return null;
  if (loading) {
    return <p className="scan-run-detail-notice">読み込み中…</p>;
  }
  if (errors === "error") {
    return <p className="scan-run-detail-notice error">エラー明細を取得できませんでした。</p>;
  }
  if (errors === undefined || errors.length === 0) return null;

  const shown = errors.slice(0, MAX_ERRORS_SHOWN);
  const remaining = errors.length - shown.length;
  return (
    <ul className="scan-run-errors">
      {shown.map((e) => (
        <li key={e.id}>
          {e.relative_path && <code>{e.relative_path}</code>}
          <span>{e.message}</span>
        </li>
      ))}
      {remaining > 0 && <li className="scan-run-errors-more">他{remaining}件</li>}
    </ul>
  );
}

function ProjectDetailView({ projectId, onBack, onOpenVideo }: Props) {
  const [project, setProject] = useState<Project | null>(null);
  const [videos, setVideos] = useState<Video[]>([]);
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanResult, setScanResult] = useState<ScanResult | null>(null);

  const [scanRuns, setScanRuns] = useState<ScanRun[]>([]);
  const [scanRunsError, setScanRunsError] = useState("");
  const [scanRunsStale, setScanRunsStale] = useState(false);
  const hasLoadedScanRunsRef = useRef(false);
  const [expandedRunIds, setExpandedRunIds] = useState<Set<number>>(new Set());
  const [runErrors, setRunErrors] = useState<
    Record<number, ScanError[] | "error">
  >({});
  const [runErrorsLoading, setRunErrorsLoading] = useState<Set<number>>(
    new Set()
  );

  const reload = useCallback(() => {
    fetchProject(projectId)
      .then(setProject)
      .catch(() => setError("案件を取得できませんでした"));
    fetchProjectVideos(projectId)
      .then(setVideos)
      .catch(() => setError("動画一覧を取得できませんでした"));
  }, [projectId]);

  useEffect(reload, [reload]);

  const loadRunErrors = useCallback(
    (scanRunId: number) => {
      setRunErrorsLoading((prev) => new Set(prev).add(scanRunId));
      fetchScanRunErrors(projectId, scanRunId)
        .then((errors) => {
          setRunErrors((prev) => ({ ...prev, [scanRunId]: errors }));
        })
        .catch(() => {
          setRunErrors((prev) => ({ ...prev, [scanRunId]: "error" }));
        })
        .finally(() => {
          setRunErrorsLoading((prev) => {
            const next = new Set(prev);
            next.delete(scanRunId);
            return next;
          });
        });
    },
    [projectId]
  );

  const reloadScanRuns = useCallback(() => {
    fetchScanRuns(projectId)
      .then((runs) => {
        const latest = runs.slice(0, MAX_HISTORY);
        hasLoadedScanRunsRef.current = true;
        setScanRuns(latest);
        setScanRunsError("");
        setScanRunsStale(false);
        const first = latest[0];
        if (first && (first.error_count ?? 0) > 0) {
          loadRunErrors(first.id);
        }
      })
      .catch(() => {
        if (hasLoadedScanRunsRef.current) {
          setScanRunsStale(true);
        } else {
          setScanRunsError(
            "スキャン履歴を取得できませんでした。動画一覧と360°ビューアは引き続き利用できます。"
          );
        }
      });
  }, [projectId, loadRunErrors]);

  useEffect(reloadScanRuns, [reloadScanRuns]);

  const toggleRun = (run: ScanRun) => {
    const willExpand = !expandedRunIds.has(run.id);
    setExpandedRunIds((prev) => {
      const next = new Set(prev);
      if (next.has(run.id)) {
        next.delete(run.id);
      } else {
        next.add(run.id);
      }
      return next;
    });
    if (
      willExpand &&
      (runErrors[run.id] === undefined || runErrors[run.id] === "error")
    ) {
      loadRunErrors(run.id);
    }
  };

  const onScan = async () => {
    setScanning(true);
    setError("");
    setScanResult(null);
    try {
      const result = await scanProject(projectId);
      setScanResult(result);
      reload();
    } catch (err) {
      setError(`スキャンに失敗しました: ${(err as Error).message}`);
    } finally {
      setScanning(false);
      reloadScanRuns();
    }
  };

  return (
    <section>
      <button className="back" onClick={onBack}>
        ← 案件一覧へ戻る
      </button>
      {project && (
        <>
          <div className="section-head">
            <h2>{project.name}</h2>
            <button onClick={onScan} disabled={scanning || !project.folder_path}>
              {scanning ? "スキャン中..." : "フォルダをスキャン"}
            </button>
          </div>
          <p className="meta">
            {project.folder_path ?? "フォルダ未登録(案件一覧から登録し直してください)"}
          </p>
          {project.note && <p className="note">{project.note}</p>}
        </>
      )}

      {scanResult && (
        <p className="notice">
          スキャン完了: 追加 {scanResult.added} / 更新 {scanResult.updated} / 削除{" "}
          {scanResult.removed} / サムネイル生成 {scanResult.thumbnails_generated}
          {!scanResult.ffprobe_available &&
            " ※FFprobeが見つからないため、動画メタデータは取得できませんでした"}
          {!scanResult.ffmpeg_available &&
            " ※FFmpegが見つからないため、サムネイルは生成できませんでした"}
        </p>
      )}
      {error && <p className="error">{error}</p>}

      <section className="scan-diagnostics">
        <h3>スキャン履歴</h3>
        {scanRunsError ? (
          <p className="notice">{scanRunsError}</p>
        ) : (
          <>
            {scanRunsStale && (
              <p className="notice">
                スキャン履歴を更新できませんでした。表示中の内容は前回取得時のものです。
              </p>
            )}
            {hasLoadedScanRunsRef.current && scanRuns.length === 0 && (
              <p className="empty">
                まだスキャン履歴がありません。「フォルダをスキャン」を実行すると、結果がここに表示されます。
              </p>
            )}
            {scanRuns.length > 0 && (
              <ul className="scan-run-list">
                {scanRuns.map((run, index) => {
                  const isLatest = index === 0;
                  const isExpanded = isLatest || expandedRunIds.has(run.id);
                  return (
                    <li key={run.id} className="scan-run-item">
                      {isLatest ? (
                        <div className="scan-run-summary">
                          <ScanRunSummary run={run} />
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="scan-run-summary scan-run-summary-toggle"
                          onClick={() => toggleRun(run)}
                          aria-expanded={isExpanded}
                        >
                          <ScanRunSummary run={run} />
                        </button>
                      )}
                      {isExpanded && (
                        <div className="scan-run-detail">
                          <ScanRunErrorDetail
                            run={run}
                            loading={runErrorsLoading.has(run.id)}
                            errors={runErrors[run.id]}
                          />
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </>
        )}
      </section>

      {videos.length === 0 ? (
        <p className="empty">
          動画がまだ登録されていません。「フォルダをスキャン」を実行してください。
        </p>
      ) : (
        <div className="video-grid">
          {videos.map((v) => (
            <button
              key={v.id}
              className="video-card"
              onClick={() => onOpenVideo(v.id)}
            >
              {v.has_thumbnail ? (
                <img src={thumbnailUrl(v.id)} alt="" loading="lazy" />
              ) : (
                <div className="thumb-placeholder">サムネイルなし</div>
              )}
              <span className="video-name">{v.file_name}</span>
              <span className="meta">
                {formatDuration(v.duration_seconds)}
                {v.width && v.height ? ` / ${v.width}×${v.height}` : ""}
                {` / ${formatBytes(v.size_bytes)}`}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

export default ProjectDetailView;
