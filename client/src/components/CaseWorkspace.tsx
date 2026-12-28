import { useEffect, useMemo, useState, type ChangeEvent, type FormEvent } from "react";
import { Archive, ArrowLeft, Check, CheckCircle2, FileText, History, Paperclip, Plus, ShieldCheck, Upload, UserPlus, XCircle } from "lucide-react";
import { useAuth } from "@/_core/hooks/useAuth";
import { startLogin } from "@/const";
import { trpc } from "@/lib/trpc";
import { downloadEvidenceAttachment, readMirroredSessionToken } from "@/lib/evidenceDownload";
import "./CaseWorkspace.css";

type CaseTab = "overview" | "participants" | "evidence" | "activity" | "reports";
type Risk = "critical" | "high" | "medium" | "low" | "info";

const newCaseKey = () => `MIS-${new Date().toISOString().slice(0, 10).replaceAll("-", "")}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
const formatDate = (value: Date | string) => new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const fileToBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onerror = () => reject(new Error("The evidence file could not be read."));
  reader.onload = () => resolve(typeof reader.result === "string" ? reader.result.split(",")[1] ?? "" : "");
  reader.readAsDataURL(file);
});

function Notice({ children }: { children: React.ReactNode }) {
  return <div className="case-notice" role="status">{children}</div>;
}

export default function CaseWorkspace() {
  const { user, isAuthenticated, loading: authLoading, logout } = useAuth();
  const utils = trpc.useUtils();
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [tab, setTab] = useState<CaseTab>("overview");
  const [showArchived, setShowArchived] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [newCase, setNewCase] = useState({ missionKey: newCaseKey(), title: "", account: "", scope: "", risk: "medium" as Risk });
  const [editCase, setEditCase] = useState({ title: "", account: "", scope: "", risk: "medium" as Risk });
  const [assignmentUserId, setAssignmentUserId] = useState("");
  const [assignmentRole, setAssignmentRole] = useState<"analyst" | "reviewer" | "approver">("reviewer");
  const [approvalType, setApprovalType] = useState("Human case review");
  const [approvalSummary, setApprovalSummary] = useState("");
  const [approvalAssignee, setApprovalAssignee] = useState("");
  const [decisionNote, setDecisionNote] = useState("");
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploadResetKey, setUploadResetKey] = useState(0);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [reportTitle, setReportTitle] = useState("");
  const [reportSummary, setReportSummary] = useState("");
  const [selectedEvidenceIds, setSelectedEvidenceIds] = useState<number[]>([]);
  const [selectedReportId, setSelectedReportId] = useState<number | null>(null);
  const [exportFormat, setExportFormat] = useState<"markdown" | "json">("markdown");
  const [exporting, setExporting] = useState(false);

  const casesQuery = trpc.missions.list.useQuery({ includeArchived: true }, { enabled: isAuthenticated, retry: false });
  const cases = useMemo(() => casesQuery.data ?? [], [casesQuery.data]);
  const visibleCases = useMemo(() => showArchived ? cases : cases.filter((item) => !item.archived), [cases, showArchived]);
  const selectedCase = cases.find((item) => item.id === selectedId) ?? null;

  useEffect(() => {
    if (selectedId && !cases.some((item) => item.id === selectedId)) setSelectedId(cases[0]?.id ?? null);
    if (!selectedId && cases[0]) setSelectedId(cases[0].id);
  }, [cases, selectedId]);

  const detailQuery = trpc.missions.detail.useQuery({ missionId: selectedId ?? 0 }, { enabled: isAuthenticated && Boolean(selectedId), retry: false });
  const detail = detailQuery.data;
  const mission = detail?.mission ?? selectedCase;
  const assignments = detail?.assignments ?? [];
  const approvals = detail?.approvals ?? [];
  const attachments = detail?.attachments ?? [];
  const attachmentIds = useMemo(() => detail?.attachments?.map((item) => item.id) ?? [], [detail?.attachments]);
  const activity = detail?.activity ?? [];
  const missionKey = mission?.missionKey ?? "";
  const reportsQuery = trpc.reports.history.useQuery({ missionId: missionKey }, { enabled: isAuthenticated && Boolean(missionKey) && tab === "reports", retry: false });
  const reports = reportsQuery.data ?? [];
  const integrityQuery = trpc.missions.verifyActivity.useQuery({ missionId: selectedId ?? 0 }, { enabled: isAuthenticated && Boolean(selectedId) && tab === "activity", retry: false });
  const usersQuery = trpc.missions.users.useQuery(undefined, { enabled: isAuthenticated && user?.role === "admin", retry: false });

  useEffect(() => {
    if (!mission) return;
    setEditCase({ title: mission.title, account: mission.account, scope: mission.scope, risk: mission.risk });
    setReportTitle(mission.title);
    setReportSummary("");
    setSelectedReportId(null);
    setTab("overview");
  // Only reset the forms when the selected canonical case changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mission?.id]);

  useEffect(() => {
    setSelectedEvidenceIds(attachmentIds);
  }, [attachmentIds, mission?.id]);

  useEffect(() => {
    if (reports.length && !reports.some((item) => item.id === selectedReportId)) setSelectedReportId(reports[0].id);
    if (!reports.length) setSelectedReportId(null);
  }, [reports, selectedReportId]);

  const selectedReport = reports.find((item) => item.id === selectedReportId) ?? reports[0] ?? null;
  const canManage = Boolean(user && mission && (user.role === "admin" || mission.ownerId === user.id));
  const canContribute = Boolean(canManage || assignments.some((item) => item.userId === user?.id && (item.role === "analyst" || item.role === "reviewer")));
  const archived = Boolean(mission?.archived || mission?.status === "archived");

  const refreshCase = async (id = selectedId, key = missionKey) => {
    await Promise.all([
      utils.missions.list.invalidate({ includeArchived: true }),
      id ? utils.missions.detail.invalidate({ missionId: id }) : Promise.resolve(),
      key ? utils.reports.history.invalidate({ missionId: key }) : Promise.resolve(),
    ]);
  };

  const createMutation = trpc.missions.create.useMutation({
    onSuccess: async (created) => {
      setSelectedId(created.id);
      setShowCreate(false);
      setNewCase({ missionKey: newCaseKey(), title: "", account: "", scope: "", risk: "medium" });
      setNotice("Case created. Its canonical identity and owner are now persisted.");
      await utils.missions.list.invalidate({ includeArchived: true });
    },
    onError: (error) => setNotice(error.message),
  });
  const updateMutation = trpc.missions.update.useMutation({ onSuccess: async () => { setNotice("Case scope and details updated."); await refreshCase(); }, onError: (error) => setNotice(error.message) });
  const assignMutation = trpc.missions.assign.useMutation({ onSuccess: async () => { setAssignmentUserId(""); setNotice("Participant role updated."); await refreshCase(); }, onError: (error) => setNotice(error.message) });
  const requestMutation = trpc.missions.requestApproval.useMutation({ onSuccess: async () => { setApprovalSummary(""); setNotice("Human review requested. The decision will be recorded in the activity ledger."); await refreshCase(); }, onError: (error) => setNotice(error.message) });
  const decideMutation = trpc.missions.decideApproval.useMutation({ onSuccess: async () => { setDecisionNote(""); setNotice("Review decision recorded."); await refreshCase(); }, onError: (error) => setNotice(error.message) });
  const archiveMutation = trpc.missions.archive.useMutation({ onSuccess: async () => { setShowArchived(true); setTab("overview"); setNotice("Case archived. It remains readable and is now immutable."); await refreshCase(); }, onError: (error) => setNotice(error.message) });
  const attachMutation = trpc.missions.attachEvidence.useMutation({
    onSuccess: async () => {
      setSelectedFile(null);
      setUploadResetKey((value) => value + 1);
      setNotice("Evidence stored privately with its SHA-256 digest and uploader.");
      await refreshCase();
    },
    onError: (error) => setNotice(error.message),
  });
  const generateMutation = trpc.reports.generate.useMutation({
    onSuccess: async (report) => {
      setSelectedReportId(report.id);
      setNotice(`Canonical report revision ${report.revision} created.`);
      setTab("reports");
      await refreshCase(selectedId, missionKey);
    },
    onError: (error) => setNotice(error.message),
  });

  const openEvidence = async (attachment: { id: number; url: string; fileName: string }) => {
    if (downloadingId !== null) return;
    setDownloadingId(attachment.id);
    setNotice(null);
    try {
      const result = await downloadEvidenceAttachment({
        url: attachment.url,
        fileName: attachment.fileName,
        token: readMirroredSessionToken(),
      });
      if (!result.ok) {
        if (result.network) {
          window.open(attachment.url, "_blank", "noopener,noreferrer");
        } else {
          setNotice(result.message);
        }
      }
    } finally {
      setDownloadingId(null);
    }
  };

  const submitCreate = (event: FormEvent) => {
    event.preventDefault();
    createMutation.mutate(newCase);
  };
  const submitUpdate = (event: FormEvent) => {
    event.preventDefault();
    if (!mission) return;
    updateMutation.mutate({ missionId: mission.id, ...editCase });
  };
  const submitAttachment = async () => {
    if (!mission || !selectedFile) return;
    try {
      const contentBase64 = await fileToBase64(selectedFile);
      attachMutation.mutate({ missionId: mission.id, fileName: selectedFile.name, mimeType: selectedFile.type || "application/octet-stream", contentBase64 });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The evidence file could not be prepared.");
    }
  };
  const chooseFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null;
    if (file && file.size > 5 * 1024 * 1024) {
      setNotice("Evidence attachments are limited to 5 MB.");
      event.target.value = "";
      return;
    }
    setSelectedFile(file);
  };
  const generateReport = () => {
    if (!mission) return;
    generateMutation.mutate({
      missionId: mission.id,
      ...(reportTitle.trim() ? { title: reportTitle.trim() } : {}),
      ...(reportSummary.trim() ? { summary: reportSummary.trim() } : {}),
      evidenceIds: selectedEvidenceIds,
    });
  };
  const exportReport = async () => {
    if (!selectedReport) return;
    setExporting(true);
    setNotice(null);
    try {
      const result = await utils.reports.export.fetch({ reportId: selectedReport.id, format: exportFormat });
      const blob = new Blob([result.content], { type: exportFormat === "json" ? "application/json" : "text/markdown" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = result.fileName;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice(`Exported ${result.fileName} from the authenticated server snapshot.`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "The report could not be exported.");
    } finally {
      setExporting(false);
    }
  };

  if (authLoading) return <div className="case-app case-auth-screen"><ShieldCheck size={28} /><h1>Checking NEXUS session</h1></div>;
  if (!isAuthenticated) return <div className="case-app case-auth-screen"><ShieldCheck size={30} /><p className="case-kicker">Private assessment case management</p><h1>Sign in to NEXUS</h1><p>Create a case, define its authorized scope, preserve evidence, request human review, and export immutable report revisions. No local demo records are used.</p><button className="case-primary" onClick={startLogin}>Sign in with your provider</button></div>;

  return <div className="case-app">
    <header className="case-topbar">
      <div className="case-brand"><span className="case-brand-mark">N</span><div><strong>NEXUS</strong><small>Private case management</small></div></div>
      <div className="case-session"><span className="case-online" /> <span>{user?.name ?? user?.email ?? "Authenticated operator"}</span><small>{user?.role === "admin" ? "Administrator" : "Operator"}</small><button onClick={() => void logout()}>Sign out</button></div>
    </header>
    <div className="case-layout">
      <aside className="case-directory">
        <div className="case-directory-heading"><div><p className="case-kicker">Canonical workspace</p><h2>Cases</h2></div><button aria-label="Create case" onClick={() => setShowCreate((value) => !value)}><Plus size={17} /></button></div>
        <label className="case-archived-toggle"><input type="checkbox" checked={showArchived} onChange={(event) => setShowArchived(event.target.checked)} /> Show archived cases</label>
        <div className="case-list">
          {casesQuery.isLoading ? <p className="case-muted">Loading cases…</p> : visibleCases.length ? visibleCases.map((item) => <button key={item.id} className={selectedId === item.id ? "selected" : ""} onClick={() => { setSelectedId(item.id); setNotice(null); }}><span className={`case-risk-dot risk-${item.risk}`} /><span><strong>{item.title}</strong><small>{item.missionKey} · {item.account}</small></span>{item.archived && <Archive size={13} />}</button>) : <p className="case-muted">{showArchived ? "No cases in this workspace." : "No active cases. Create one to begin."}</p>}
        </div>
        <button className="case-directory-create" onClick={() => setShowCreate((value) => !value)}><Plus size={14} /> New case</button>
      </aside>
      <main className="case-main">
        {notice && <Notice>{notice}<button aria-label="Dismiss notification" onClick={() => setNotice(null)}>×</button></Notice>}
        {showCreate && <section className="case-panel case-create-panel"><div className="case-panel-heading"><div><p className="case-kicker">New canonical case</p><h2>Create an assessment case</h2></div><button onClick={() => setShowCreate(false)}><XCircle size={17} /></button></div><form onSubmit={submitCreate} className="case-form-grid"><label>Case key<input required value={newCase.missionKey} onChange={(event) => setNewCase((state) => ({ ...state, missionKey: event.target.value.toUpperCase() }))} /></label><label>Assessment title<input required minLength={3} value={newCase.title} onChange={(event) => setNewCase((state) => ({ ...state, title: event.target.value }))} /></label><label>Account / client<input required minLength={2} value={newCase.account} onChange={(event) => setNewCase((state) => ({ ...state, account: event.target.value }))} /></label><label>Initial risk<select value={newCase.risk} onChange={(event) => setNewCase((state) => ({ ...state, risk: event.target.value as Risk }))}><option value="critical">Critical</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option><option value="info">Info</option></select></label><label className="case-full">Authorized scope<textarea required minLength={3} value={newCase.scope} onChange={(event) => setNewCase((state) => ({ ...state, scope: event.target.value }))} placeholder="Systems, networks, and activities explicitly authorized for this case." /></label><footer><button type="button" onClick={() => setShowCreate(false)}>Cancel</button><button className="case-primary" disabled={createMutation.isPending}>{createMutation.isPending ? "Creating…" : "Create case"}</button></footer></form></section>}
        {!mission ? <section className="case-empty"><ShieldCheck size={28} /><h2>{casesQuery.isLoading ? "Loading canonical cases" : "No case selected"}</h2><p>{casesQuery.isLoading ? "Reading your authenticated workspace." : "Create a case to establish its owner, scope, participants, evidence, review decisions, activity, and reports."}</p>{!showCreate && <button className="case-primary" onClick={() => setShowCreate(true)}><Plus size={15} /> Create first case</button>}</section> : <>
          <section className="case-header"><div><p className="case-kicker">{mission.missionKey} · {mission.account}</p><h1>{mission.title}</h1><p>{mission.scope}</p></div><div className="case-header-status"><span className={`case-status ${archived ? "archived" : ""}`}>{archived ? "Archived · read only" : mission.status.replaceAll("_", " ")}</span><span>{mission.risk} risk</span></div></section>
          <nav className="case-tabs" aria-label="Case workspace">{(["overview", "participants", "evidence", "activity", "reports"] as CaseTab[]).map((item) => <button key={item} className={tab === item ? "active" : ""} onClick={() => setTab(item)}>{item === "overview" ? "Case" : item === "participants" ? "Participants & review" : item[0].toUpperCase() + item.slice(1)}</button>)}</nav>
          {detailQuery.isLoading ? <p className="case-muted case-loading">Loading persisted case…</p> : detailQuery.error ? <section className="case-empty"><XCircle size={24} /><h2>Case unavailable</h2><p>{detailQuery.error.message}</p></section> : mission && <>
            {tab === "overview" && <div className="case-grid"><section className="case-panel"><div className="case-panel-heading"><h2>Case scope</h2>{canManage && !archived && <button onClick={() => setEditCase({ title: mission.title, account: mission.account, scope: mission.scope, risk: mission.risk })}>Edit</button>}</div><dl className="case-definition"><div><dt>Canonical ID</dt><dd>{mission.missionKey} (database case {mission.id})</dd></div><div><dt>Owner</dt><dd>{mission.ownerName ?? mission.ownerEmail ?? `User ${mission.ownerId}`}</dd></div><div><dt>Account</dt><dd>{mission.account}</dd></div><div><dt>Risk</dt><dd>{mission.risk}</dd></div><div><dt>Created</dt><dd>{formatDate(mission.createdAt)}</dd></div><div><dt>Last updated</dt><dd>{formatDate(mission.updatedAt)}</dd></div></dl><p className="case-scope-copy">{mission.scope}</p></section><section className="case-panel"><div className="case-panel-heading"><h2>Workflow state</h2><ShieldCheck size={17} /></div><div className="case-workflow"><div><span>Cases</span><strong>1 canonical identity</strong></div><div><span>Participants</span><strong>{assignments.length} assigned</strong></div><div><span>Evidence</span><strong>{attachments.length} artifacts</strong></div><div><span>Human decisions</span><strong>{approvals.filter((item) => item.status !== "pending").length} recorded</strong></div><div><span>Report revisions</span><strong>{reports.length || "Open Reports to load"}</strong></div></div>{canManage && !archived && <form className="case-inline-form" onSubmit={submitUpdate}><label>Title<input value={editCase.title} onChange={(event) => setEditCase((state) => ({ ...state, title: event.target.value }))} required minLength={3} /></label><label>Account<input value={editCase.account} onChange={(event) => setEditCase((state) => ({ ...state, account: event.target.value }))} required minLength={2} /></label><label className="case-full">Authorized scope<textarea value={editCase.scope} onChange={(event) => setEditCase((state) => ({ ...state, scope: event.target.value }))} required minLength={3} /></label><button className="case-primary" disabled={updateMutation.isPending}>{updateMutation.isPending ? "Saving…" : "Save case details"}</button></form>}{canManage && !archived && <button className="case-danger" onClick={() => archiveMutation.mutate({ missionId: mission.id })} disabled={archiveMutation.isPending}><Archive size={14} /> Archive case</button>}{archived && <p className="case-readonly"><Archive size={14} /> Archived cases remain readable. Create, edit, evidence, review, report, and assignment mutations are blocked.</p>}</section></div>}
            {tab === "participants" && <div className="case-grid"><section className="case-panel"><div className="case-panel-heading"><h2>Participants</h2><UserPlus size={16} /></div><div className="case-people">{assignments.map((item) => <div key={item.id}><span>{item.name ?? item.email ?? `User ${item.userId}`}<small>{item.email}</small></span><strong>{item.role}</strong></div>)}</div>{user?.role === "admin" && !archived && <div className="case-inline-form case-assignment"><label>Operator<select value={assignmentUserId} onChange={(event) => setAssignmentUserId(event.target.value)}><option value="">Select operator</option>{usersQuery.data?.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name ?? candidate.email ?? `User ${candidate.id}`}</option>)}</select></label><label>Role<select value={assignmentRole} onChange={(event) => setAssignmentRole(event.target.value as typeof assignmentRole)}><option value="analyst">Analyst</option><option value="reviewer">Reviewer</option><option value="approver">Approver</option></select></label><button className="case-primary" disabled={!assignmentUserId || assignMutation.isPending} onClick={() => mission && assignMutation.mutate({ missionId: mission.id, userId: Number(assignmentUserId), role: assignmentRole })}>Assign</button></div>}{user?.role !== "admin" && <p className="case-muted">Operator assignment is restricted to NEXUS administrators.</p>}</section><section className="case-panel"><div className="case-panel-heading"><h2>Human review</h2><CheckCircle2 size={16} /></div>{canContribute && !archived && <div className="case-inline-form"><label>Review type<input value={approvalType} onChange={(event) => setApprovalType(event.target.value)} required minLength={3} /></label><label className="case-full">What requires review?<textarea value={approvalSummary} onChange={(event) => setApprovalSummary(event.target.value)} required minLength={3} placeholder="Describe the evidence or action requiring a human decision." /></label>{user?.role === "admin" && <label>Assigned approver (optional)<select value={approvalAssignee} onChange={(event) => setApprovalAssignee(event.target.value)}><option value="">Administrator queue</option>{usersQuery.data?.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name ?? candidate.email ?? `User ${candidate.id}`}</option>)}</select></label>}<button className="case-primary" disabled={!approvalSummary.trim() || requestMutation.isPending} onClick={() => mission && requestMutation.mutate({ missionId: mission.id, type: approvalType, summary: approvalSummary, assignedApproverId: approvalAssignee ? Number(approvalAssignee) : null })}>Request human review</button></div>}<div className="case-approvals">{approvals.map((approval) => <article key={approval.id}><div><strong>{approval.type}</strong><span className={`case-status ${approval.status}`}>{approval.status}</span></div><p>{approval.summary}</p><small>Requested by {approval.requestedById === user?.id ? "you" : `user ${approval.requestedById}`} · {formatDate(approval.createdAt)}</small>{approval.decisionNote && <p className="case-decision-note">Decision: {approval.decisionNote}</p>}{approval.status === "pending" && (user?.role === "admin" || approval.assignedApproverId === user?.id) && !archived && <div className="case-decision-controls"><input aria-label="Decision note" value={decisionNote} onChange={(event) => setDecisionNote(event.target.value)} placeholder="Decision note" /><button className="case-primary" onClick={() => decideMutation.mutate({ approvalId: approval.id, decision: "approved", decisionNote })}><Check size={13} /> Approve</button><button className="case-danger" onClick={() => decideMutation.mutate({ approvalId: approval.id, decision: "rejected", decisionNote })}><XCircle size={13} /> Reject</button></div>}</article>)}{!approvals.length && <p className="case-muted">No human review requests have been recorded.</p>}</div></section></div>}
            {tab === "evidence" && <section className="case-panel"><div className="case-panel-heading"><div><p className="case-kicker">Private chain of custody</p><h2>Evidence attachments</h2></div><Paperclip size={17} /></div>{canContribute && !archived && <div className="case-upload"><input key={uploadResetKey} aria-label="Evidence file" type="file" onChange={chooseFile} /><button className="case-primary" disabled={!selectedFile || attachMutation.isPending} onClick={() => void submitAttachment()}><Upload size={14} /> {attachMutation.isPending ? "Storing…" : "Store evidence"}</button><small>Maximum 5 MB. Files are written to the configured private provider, never public evidence storage.</small></div>}<div className="case-evidence-list">{attachments.map((item) => <article key={item.id}><FileText size={16} /><div><strong>{item.fileName}</strong><small>{item.mimeType} · {item.sizeBytes} bytes · SHA-256 {item.sha256 ?? "legacy metadata"}</small><small>Uploaded by {item.uploaderName ?? item.uploaderEmail ?? `user ${item.uploadedById}`} · {formatDate(item.createdAt)}</small></div><a href={item.url} download={item.fileName} aria-busy={downloadingId === item.id} onClick={(event) => { event.preventDefault(); void openEvidence(item); }}>{downloadingId === item.id ? "Preparing…" : "Download"}</a></article>)}{!attachments.length && <p className="case-muted">No evidence has been attached to this case.</p>}</div></section>}
            {tab === "activity" && <section className="case-panel"><div className="case-panel-heading"><div><p className="case-kicker">Chronological audit ledger</p><h2>Activity</h2></div><History size={17} /></div><div className="case-integrity"><span>Hash-chain verification</span><strong className={integrityQuery.data?.valid ? "valid" : "invalid"}>{integrityQuery.data ? integrityQuery.data.valid ? `Valid · ${integrityQuery.data.checked} hashed entries` : `Invalid at entry ${integrityQuery.data.firstInvalidId}` : integrityQuery.isLoading ? "Checking…" : "Unavailable"}</strong>{integrityQuery.data && integrityQuery.data.legacyCount > 0 && <small>{integrityQuery.data.legacyCount} legacy entries are identified separately and are not claimed as verified.</small>}</div><ol className="case-timeline">{activity.map((item) => <li key={item.id}><time>{formatDate(item.createdAt)}</time><div><strong>{item.action.replaceAll("_", " ")}</strong><p>{item.summary}</p><small>{item.actorName ?? item.actorEmail ?? "NEXUS system"} · entry {item.id}{item.entryHash ? ` · ${item.entryHash.slice(0, 12)}…` : " · legacy entry"}</small></div></li>)}</ol>{!activity.length && <p className="case-muted">No activity has been recorded.</p>}</section>}
            {tab === "reports" && <div className="case-report-layout"><section className="case-panel"><div className="case-panel-heading"><div><p className="case-kicker">Immutable historical snapshots</p><h2>Report revisions</h2></div><FileText size={17} /></div><div className="case-report-list">{reports.map((report) => <button key={report.id} className={selectedReport?.id === report.id ? "selected" : ""} onClick={() => setSelectedReportId(report.id)}><span>#{report.id}</span><div><strong>{report.title}</strong><small>{report.source === "canonical" ? `Canonical revision ${report.revision}` : "Legacy report · separately identified"} · {formatDate(report.createdAt)}</small></div></button>)}{!reports.length && <p className="case-muted">No report has been generated for this case.</p>}</div></section><section className="case-panel"><div className="case-panel-heading"><h2>Generate a revision</h2><ShieldCheck size={16} /></div>{!archived ? <div className="case-inline-form"><label>Report title<input value={reportTitle} onChange={(event) => setReportTitle(event.target.value)} placeholder="Defaults to the case title" /></label><label className="case-full">Report summary<input value={reportSummary} onChange={(event) => setReportSummary(event.target.value)} placeholder="Optional server-side narrative; case identity is never client-supplied" /></label><fieldset className="case-evidence-picker"><legend>Evidence included in this revision</legend>{attachments.map((item) => <label key={item.id}><input type="checkbox" checked={selectedEvidenceIds.includes(item.id)} onChange={(event) => setSelectedEvidenceIds((ids) => event.target.checked ? Array.from(new Set([...ids, item.id])) : ids.filter((id) => id !== item.id))} /> {item.fileName}</label>)}{!attachments.length && <small>No evidence artifacts are attached.</small>}</fieldset><button className="case-primary" onClick={generateReport} disabled={generateMutation.isPending}>{generateMutation.isPending ? "Generating…" : "Generate canonical revision"}</button></div> : <p className="case-readonly">Archived cases cannot generate new report revisions.</p>}{selectedReport && <div className="case-export"><div><p className="case-kicker">Selected snapshot</p><h3>{selectedReport.title}</h3><p>{selectedReport.source === "canonical" ? `Revision ${selectedReport.revision} · report ${selectedReport.id}` : "Legacy report · no canonical revision claim"}</p></div><div className="case-export-controls"><select aria-label="Export format" value={exportFormat} onChange={(event) => setExportFormat(event.target.value as typeof exportFormat)}><option value="markdown">Markdown</option><option value="json">JSON</option></select><button className="case-primary" disabled={exporting} onClick={() => void exportReport()}>{exporting ? "Exporting…" : "Export selected report"}</button></div></div>}</section></div>}
          </>}
        </>}
      </main>
    </div>
  </div>;
}
