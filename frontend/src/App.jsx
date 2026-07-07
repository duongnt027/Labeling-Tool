import { useEffect, useMemo, useRef, useState } from 'react';

const API_BASE = '';

const filenameFromPath = (path) => (path ? path.split('/').pop() : '');

// Class mặc định gán sẵn cho mọi Bbox/Segment mới tạo — người dùng có thể sửa lại sau.
const DEFAULT_BOX_CLASS = 'Object';
// Point segment nhỏ hơn handle bbox 0.25 (10px → 7.5px trên màn hình).
const SEGMENT_POINT_PX = 7.5;

const ToolIconBbox = () => (
  <svg className="tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <rect x="4" y="6" width="16" height="12" rx="1" />
  </svg>
);
const ToolIconSegment = () => (
  <svg className="tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <polygon points="12,4 20,20 4,20" />
  </svg>
);
const ToolIconPan = () => (
  <svg className="tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <path d="M12 3v18M3 12h18" />
    <path d="M12 3l-2.5 2.5M12 3l2.5 2.5M21 12l-2.5-2.5M21 12l-2.5 2.5" />
  </svg>
);
const ToolIconCaption = () => (
  <svg className="tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <path d="M7 4h10a3 3 0 0 1 3 3v5a3 3 0 0 1-3 3H11l-4 3v-3H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z" />
  </svg>
);

// Bảng màu cố định cho từng class (mỗi class 1 màu riêng, khác nhau rõ ràng).
// Khi bấm chọn box KHÔNG đổi màu nữa — box giữ đúng màu theo class của nó.
const CLASS_COLORS = [
  '#38bdf8', '#f472b6', '#facc15', '#34d399', '#a78bfa', '#fb923c',
  '#22d3ee', '#f87171', '#4ade80', '#c084fc', '#fbbf24', '#60a5fa',
  '#e879f9', '#2dd4bf', '#fca5a5', '#a3e635',
];

const hashString = (str) => {
  let hash = 0;
  for (let i = 0; i < str.length; i++) hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  return hash;
};

const hexToRgba = (hex, alpha) => {
  const h = hex.replace('#', '');
  const r = parseInt(h.substring(0, 2), 16);
  const g = parseInt(h.substring(2, 4), 16);
  const b = parseInt(h.substring(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

function App() {
  const [token, setToken] = useState(localStorage.getItem('token') || '');
  const [user, setUser] = useState(null);
  const [tasks, setTasks] = useState([]);
  const [jobs, setJobs] = useState([]);
  const [users, setUsers] = useState([]);
  const [selectedTaskId, setSelectedTaskId] = useState(null);
  const [selectedJobId, setSelectedJobId] = useState(null);
  // Tăng mỗi lần mở job để ép fetch lại job/annotations mới nhất, kể cả khi
  // mở lại đúng job đang chọn (vd sau khi admin import labels) — nếu không,
  // React thấy selectedJobId không đổi giá trị nên bỏ qua effect, giữ data cũ
  // và người dùng phải reload cả trang mới thấy label mới.
  const [jobLoadNonce, setJobLoadNonce] = useState(0);
  const [view, setView] = useState('dashboard');
  const [showCreateTaskForm, setShowCreateTaskForm] = useState(false);
  const [jobDetail, setJobDetail] = useState(null);
  const [annotations, setAnnotations] = useState([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [selectedBoxId, setSelectedBoxId] = useState(null);
  const [taskLabels, setTaskLabels] = useState([]);

  // Undo/Redo history stacks
  const [history, setHistory] = useState([]);
  const [redoHistory, setRedoHistory] = useState([]);

  const [captionDraft, setCaptionDraft] = useState('');
  const [boxCaptionDraft, setBoxCaptionDraft] = useState('');
  const [boxOcrDraft, setBoxOcrDraft] = useState('');
  const [boxClassDraft, setBoxClassDraft] = useState('');
  const [message, setMessage] = useState('');
  const [showAdminModal, setShowAdminModal] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);

  // Annotation tools: 'bbox' | 'segment' | 'pan'
  const [activeTool, setActiveTool] = useState('pan');
  const [segmentDraft, setSegmentDraft] = useState([]);
  const [segmentCursor, setSegmentCursor] = useState(null);
  const [panModifier, setPanModifier] = useState(false);
  const [contextMenu, setContextMenu] = useState(null);
  const [zoom, setZoom] = useState(1);
  const [panOffset, setPanOffset] = useState({ x: 0, y: 0 });
  const [panState, setPanState] = useState(null);
  // Kích thước ẢNH GỐC (naturalWidth/Height, lấy từ sự kiện onLoad) và kích
  // thước KHUNG CHỨA hiện có (canvas-stage, đo bằng ResizeObserver). Dùng 2 giá
  // trị này để TỰ TÍNH kích thước hiển thị (renderedImageSize) bằng JS thay vì
  // dựa vào CSS max-width/max-height:100% — vì cách CSS cũ có 1 lỗi kinh điển:
  // .image-container là flex-item của .canvas-stage nhưng bản thân nó không có
  // `height` khai báo tường minh (chỉ có max-height), nên theo spec, max-height:%
  // trên <img> con KHÔNG resolve được (bị coi như "none"). Hậu quả: <img> chỉ bị
  // giới hạn theo max-width (luôn có giá trị xác định), còn chiều cao thì tự do
  // — với ảnh NGANG, chiều rộng vốn dĩ đã là yếu tố giới hạn trước nên tình cờ
  // vẫn vừa khung; với ảnh DỌC, chiều cao mới là yếu tố cần giới hạn nhưng bị bỏ
  // qua, khiến ảnh tràn xuống dưới khung chứa rất nhiều trong khi các box overlay
  // (tính theo % kích thước khung chứa, vẫn được co đúng) bị "co dồn" vào đúng
  // phần khung nhỏ hơn nhiều so với ảnh thật -> lệch box nghiêm trọng. Tính kích
  // thước bằng JS (Math.min theo cả 2 trục) đảm bảo đúng cho MỌI tỉ lệ ảnh.
  const [naturalImageSize, setNaturalImageSize] = useState({ w: 0, h: 0 });
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const stageRef = useRef(null);

  // Form states
  const [taskNameEdit, setTaskNameEdit] = useState('');
  const [importChunkSize, setImportChunkSize] = useState('50');
  const [importFile, setImportFile] = useState(null);
  const [importSourceType, setImportSourceType] = useState('mount');
  const [importMountPath, setImportMountPath] = useState('');
  const [labelsFile, setLabelsFile] = useState(null);
  const [showImportLabelsForm, setShowImportLabelsForm] = useState(false);
  // Chặn bấm nhiều lần khi đang upload/tạo Task (dataset lớn có thể lâu) — nếu
  // không sẽ vô tình bắn nhiều request và tạo ra nhiều Task trùng nhau.
  const [isImportingTask, setIsImportingTask] = useState(false);
  const [isImportingLabels, setIsImportingLabels] = useState(false);
  const [mountInfo, setMountInfo] = useState({ container_path: '/mydataset', host_path_hint: './mydataset', datasets: [] });
  const [newUser, setNewUser] = useState({ username: '', password: '', role: 'annotator', supervisor_username: '' });
  const [exportIncludeImages, setExportIncludeImages] = useState(true);

  // Drag, resize, and draw states
  const [dragState, setDragState] = useState(null);
  const [drawState, setDrawState] = useState(null);
  const [tempBox, setTempBox] = useState(null);

  const canvasRef = useRef(null);
  const imageContainerRef = useRef(null);
  const imageRef = useRef(null);
  const boxListRef = useRef(null);
  const captionRef = useRef(null);
  const boxCaptionRef = useRef(null);
  const boxOcrRef = useRef(null);
  const boxClassRef = useRef(null);
  const initialAnnosRef = useRef(null);
  const lastMousePosRef = useRef({ x: 0.5, y: 0.5 });
  const pendingSaveRef = useRef(null); // { timer, data } — debounce lưu text field để tránh race giữa các request


  const fetchJson = async (url, options = {}) => {
    const res = await fetch(url, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(options.headers || {}),
      },
    });
    const text = await res.text();
    const data = text ? JSON.parse(text) : {};
    if (!res.ok) throw new Error(data.detail || 'Request failed');
    return data;
  };

  const refreshData = async () => {
    if (!token) return;
    try {
      const me = await fetchJson(`${API_BASE}/auth/me?token=${token}`);
      setUser(me);
      const taskData = await fetchJson(`${API_BASE}/api/tasks?token=${token}`);
      setTasks(taskData);
      const jobsData = await fetchJson(`${API_BASE}/api/jobs?token=${token}`);
      setJobs(jobsData);
      if (me.role === 'admin') {
        const usersData = await fetchJson(`${API_BASE}/api/users?token=${token}`);
        setUsers(usersData);
        const mountData = await fetchJson(`${API_BASE}/api/datasets/mount?token=${token}`);
        setMountInfo(mountData);
        if (mountData.datasets.length && !importMountPath) {
          setImportMountPath(mountData.datasets[0].relative_path);
        }
      }
    } catch (err) {
      console.error(err);
      showToast(err.message);
    }
  };

  useEffect(() => {
    refreshData();
  }, [token]);

  useEffect(() => {
    if (!user) return;
    setView((current) => {
      if (user.role === 'admin' && current === 'dashboard') return 'tasks';
      if (user.role !== 'admin' && (current === 'tasks' || current === 'task-detail')) return 'dashboard';
      return current;
    });
  }, [user]);

  const currentImage = useMemo(() => annotations[currentIndex] || null, [annotations, currentIndex]);
  // Box đang chọn render cuối cùng (z-index cao hơn) để dễ thấy handle/point.
  const visibleBoxes = useMemo(() => {
    const boxes = currentImage?.bboxes || [];
    if (!selectedBoxId) return boxes;
    const selected = boxes.find((b) => b.id === selectedBoxId);
    if (!selected) return boxes;
    return [...boxes.filter((b) => b.id !== selectedBoxId), selected];
  }, [currentImage?.bboxes, selectedBoxId]);
  // Chỉ được sửa/lưu nếu chính mình đang giữ lock của Job (job.locked_by ===
  // username mình). Nếu người khác đang giữ, vẫn cho mở Job để XEM (đổi ảnh,
  // xem annotation) nhưng mọi thao tác sửa/lưu bị chặn ở cả UI (đây) và
  // backend (save_annotations) — không cho 2 người cùng sửa 1 Job 1 lúc.
  const jobLock = jobDetail?.job;
  const canEdit = !jobLock || !jobLock.is_locked || jobLock.locked_by === user?.username;
  const jobTaskMap = useMemo(
    () => Object.fromEntries(tasks.map((task) => [task.id, `Task #${task.id}`])),
    [tasks]
  );

  const taskLabel = (task) => `Task #${task.id}`;

  // Màu của 1 class: ưu tiên vị trí của nó trong danh sách taskLabels (ổn định,
  // dàn đều bảng màu), fallback về hash tên nếu class chưa kịp có trong danh sách.
  const classColor = (name) => {
    if (!name) return null;
    const idx = taskLabels.findIndex((l) => l.name === name);
    const colorIdx = idx >= 0 ? idx : hashString(name);
    return CLASS_COLORS[colorIdx % CLASS_COLORS.length];
  };

  useEffect(() => {
    if (!token || !selectedJobId) return;
    const jobIdToOpen = selectedJobId;
    (async () => {
      // Luôn thử giành lock, nhưng KHÔNG chặn việc mở Job để xem nếu bị người
      // khác giữ — chỉ 404 (job không tồn tại)/403 (không có quyền) mới chặn
      // vào workspace. Nếu lock đang bị người khác giữ, backend trả về
      // acquired=false (không lỗi) và job.locked_by (đọc lại ở bước fetch job
      // detail ngay dưới) sẽ phản ánh đúng ai đang giữ — frontend dựa vào đó
      // để tự chuyển sang chế độ chỉ xem (canEdit ở dưới).
      try {
        await fetchJson(`${API_BASE}/api/jobs/${jobIdToOpen}/open?token=${token}`, { method: 'POST' });
      } catch (err) {
        console.error(err);
        showToast(err.message);
        setSelectedJobId(null);
        setView((v) => (v === 'annotate' ? (user?.role === 'admin' ? 'task-detail' : 'dashboard') : v));
        return;
      }
      try {
        const detail = await fetchJson(`${API_BASE}/api/jobs/${jobIdToOpen}?token=${token}`);
        setJobDetail(detail);
        setAnnotations(detail.annotations || []);
        setCurrentIndex(0);
        setSelectedBoxId(null);
        setActiveTool('pan');
        setSegmentDraft([]);
        setZoom(1);
        setPanOffset({ x: 0, y: 0 });
        setHistory([]);
        setRedoHistory([]);
        if (detail.job?.locked_by && detail.job.locked_by !== user?.username) {
          showToast(`Job đang được ${detail.job.locked_by} chỉnh sửa — bạn đang ở chế độ chỉ xem`);
        } else {
          showToast(`Job ${jobIdToOpen} loaded and locked`);
        }
      } catch (err) {
        console.error(err);
        showToast(err.message);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedJobId, token, jobLoadNonce]);

  // Tự nhả lock khi người dùng đóng tab/tắt trình duyệt (không chỉ khi bấm nút
  // "← Dashboard"). beforeunload không đợi được fetch async nên phải dùng
  // sendBeacon — trình duyệt vẫn gửi được request này ngay cả khi trang đang
  // đóng. Nếu không có bước này, lock sẽ treo tới khi hết hạn timeout
  // (JOB_LOCK_TIMEOUT_MINUTES), chặn người khác vào sửa job trong lúc đó.
  useEffect(() => {
    if (!selectedJobId || !token) return undefined;
    const beaconUnlock = () => {
      try {
        navigator.sendBeacon(`${API_BASE}/api/jobs/${selectedJobId}/unlock?token=${token}`);
      } catch (e) {
        console.error(e);
      }
    };
    window.addEventListener('beforeunload', beaconUnlock);
    window.addEventListener('pagehide', beaconUnlock);
    return () => {
      window.removeEventListener('beforeunload', beaconUnlock);
      window.removeEventListener('pagehide', beaconUnlock);
    };
  }, [selectedJobId, token]);

  useEffect(() => {
    if (!token || !jobDetail?.task?.id) return;
    fetchJson(`${API_BASE}/api/tasks/${jobDetail.task.id}/labels?token=${token}`)
      .then(setTaskLabels)
      .catch(() => setTaskLabels([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobDetail?.task?.id, token, jobLoadNonce]);

  useEffect(() => {
    if (currentImage) {
      setCaptionDraft(currentImage.caption || '');
    } else {
      setCaptionDraft('');
    }
  }, [currentImage]);

  useEffect(() => {
    const selectedBox = currentImage ? (currentImage.bboxes || []).find((b) => b.id === selectedBoxId) : null;
    setBoxCaptionDraft(selectedBox ? selectedBox.caption || '' : '');
    setBoxOcrDraft(selectedBox ? selectedBox.ocr || '' : '');
    setBoxClassDraft(selectedBox ? selectedBox.class || '' : '');
  }, [currentImage, selectedBoxId]);

  const showToast = (msg) => {
    setMessage(msg);
    setTimeout(() => {
      setMessage((prev) => (prev === msg ? '' : prev));
    }, 4000);
  };

  const saveAnnotations = async (nextAnnotations) => {
    if (!selectedJobId) return;
    // Chốt chặn cuối cùng ở frontend (mọi đường lưu — commitChange, debounce
    // gõ text, undo/redo, Ctrl+S — đều đi qua đây): không có quyền lưu thì
    // báo rõ và không gọi API, dù có lỡ sót chỗ nào chưa disable UI phía trên.
    // Backend (save_annotations) vẫn tự chặn lại lần nữa nếu request lọt qua.
    if (!canEdit) {
      showToast(`Không thể lưu: job đang được ${jobLock?.locked_by} chỉnh sửa (bạn đang ở chế độ chỉ xem)`);
      return;
    }
    try {
      await fetchJson(`${API_BASE}/api/jobs/${selectedJobId}/annotations?token=${token}`, {
        method: 'POST',
        body: JSON.stringify(nextAnnotations),
      });
    } catch (err) {
      showToast('Error saving: ' + err.message);
    }
  };

  // Debounce lưu khi gõ text (caption/ocr/class): cập nhật state ngay để UI mượt,
  // nhưng chỉ bắn 1 request lưu sau khi ngừng gõ ~400ms — tránh nhiều request
  // gõ liên tục chồng chéo nhau khiến bản lưu cuối bị 1 request cũ "đè" mất data.
  const scheduleSave = (nextAnnotations) => {
    setAnnotations(nextAnnotations);
    if (pendingSaveRef.current?.timer) clearTimeout(pendingSaveRef.current.timer);
    const timer = setTimeout(() => {
      const data = pendingSaveRef.current?.data;
      pendingSaveRef.current = null;
      if (data) saveAnnotations(data);
    }, 400);
    pendingSaveRef.current = { timer, data: nextAnnotations };
  };

  const flushPendingSave = () => {
    if (pendingSaveRef.current) {
      clearTimeout(pendingSaveRef.current.timer);
      const data = pendingSaveRef.current.data;
      pendingSaveRef.current = null;
      saveAnnotations(data);
    }
  };

  const commitChange = async (nextAnnotations, reason) => {
    setHistory((prev) => [...prev, annotations]);
    setRedoHistory([]);
    setAnnotations(nextAnnotations);
    await saveAnnotations(nextAnnotations);
    if (reason) showToast(reason);
  };

  const handleLogin = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const username = form.get('username');
    const password = form.get('password');
    const params = new URLSearchParams({ username, password });
    try {
      const res = await fetch(`${API_BASE}/auth/login?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Login failed');
      localStorage.setItem('token', data.access_token);
      setToken(data.access_token);
      setUser(data.user);
      setView(data.user?.role === 'admin' ? 'tasks' : 'dashboard');
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch(`${API_BASE}/auth/logout?token=${token}`, { method: 'POST' });
    } catch (e) {
      console.error('Logout log error:', e);
    }
    if (selectedJobId) {
      try {
        await fetchJson(`${API_BASE}/api/jobs/${selectedJobId}/unlock?token=${token}`, { method: 'POST' });
      } catch (e) {
        console.error(e);
      }
    }
    localStorage.removeItem('token');
    setToken('');
    setUser(null);
    setSelectedJobId(null);
    setSelectedTaskId(null);
    setAnnotations([]);
  };

  const handleImportDataset = async (event) => {
    event.preventDefault();
    if (isImportingTask) return; // đang xử lý rồi thì bỏ qua, tránh tạo trùng Task
    const formData = new FormData();
    formData.append('source_type', importSourceType);
    formData.append('chunk_size', importChunkSize || '0');

    if (importSourceType === 'mount') {
      if (!importMountPath) {
        showToast('Chọn dataset từ mydataset mount');
        return;
      }
      formData.append('source_path', importMountPath);
    } else {
      if (!importFile) {
        showToast('Chọn file ZIP để upload');
        return;
      }
      formData.append('file', importFile);
    }

    setIsImportingTask(true);
    showToast('Đang tải lên và tạo Task, vui lòng đợi...');
    try {
      const created = await fetch(`${API_BASE}/api/tasks/import?token=${token}`, {
        method: 'POST',
        body: formData,
      });
      const data = await created.json();
      if (!created.ok) throw new Error(data.detail || 'Import failed');
      setImportFile(null);
      setShowCreateTaskForm(false);
      await refreshData();
      setSelectedTaskId(data.id);
      setView('task-detail');
      showToast(
        importSourceType === 'mount'
          ? `Đã tạo ${taskLabel(data)} từ mydataset (symlink, không copy ảnh)`
          : `Đã tạo ${taskLabel(data)} và import dataset`
      );
    } catch (err) {
      showToast(err.message);
    } finally {
      setIsImportingTask(false);
    }
  };

  const handleImportLabels = async (event) => {
    event.preventDefault();
    if (isImportingLabels) return; // đang xử lý rồi thì bỏ qua, tránh gửi trùng request
    if (!selectedTaskId) return;
    if (!labelsFile) {
      showToast('Chọn file .json hoặc .zip chứa annos.json');
      return;
    }
    const formData = new FormData();
    formData.append('file', labelsFile);
    setIsImportingLabels(true);
    showToast('Đang tải lên labels, vui lòng đợi...');
    try {
      const res = await fetch(`${API_BASE}/api/tasks/${selectedTaskId}/import-labels?token=${token}`, {
        method: 'POST',
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail || 'Import labels failed');
      setLabelsFile(null);
      setShowImportLabelsForm(false);
      showToast(`Đã import labels cho ${data.updated_images} ảnh`);
    } catch (err) {
      showToast(err.message);
    } finally {
      setIsImportingLabels(false);
    }
  };

  const handleUpdateTaskName = async () => {
    if (!selectedTaskId || !taskNameEdit.trim()) return;
    try {
      await fetchJson(`${API_BASE}/api/tasks/${selectedTaskId}?token=${token}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: taskNameEdit.trim() }),
      });
      await refreshData();
      showToast('Đã cập nhật tên task');
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleDeleteTask = async () => {
    if (!selectedTaskId) return;
    if (!window.confirm('Xóa task này và toàn bộ job liên quan?')) return;
    try {
      await fetchJson(`${API_BASE}/api/tasks/${selectedTaskId}?token=${token}`, { method: 'DELETE' });
      setSelectedTaskId(null);
      setView('tasks');
      await refreshData();
      showToast('Đã xóa task');
    } catch (err) {
      showToast(err.message);
    }
  };

  const exitAnnotationWorkspace = async () => {
    flushPendingSave();
    if (selectedJobId) {
      try {
        await fetchJson(`${API_BASE}/api/jobs/${selectedJobId}/unlock?token=${token}`, { method: 'POST' });
      } catch (e) {
        console.error(e);
      }
    }
    setSelectedJobId(null);
    setJobDetail(null);
    setAnnotations([]);
    setView(user?.role === 'admin' ? 'task-detail' : 'dashboard');
    await refreshData();
  };

  const handleUpdateAssignee = async (jobId, assigneeUsername) => {
    if (!assigneeUsername) return;
    try {
      await fetchJson(`${API_BASE}/api/jobs/${jobId}?token=${token}`, {
        method: 'PATCH',
        body: JSON.stringify({ assignee_username: assigneeUsername }),
      });
      await refreshData();
      showToast(`Job #${jobId} assigned to ${assigneeUsername}`);
    } catch (err) {
      showToast(err.message);
    }
  };

  const openJob = (jobId, taskId) => {
    if (taskId) setSelectedTaskId(taskId);
    setSelectedJobId(jobId);
    setJobLoadNonce((n) => n + 1);
    setView('annotate');
  };

  const formatDate = (value) => {
    if (!value) return '—';
    // Backend luôn lưu/trả giờ UTC "naive" (không có hậu tố Z/offset, vd
    // "2026-07-03T07:09:12"). Nếu parse thẳng bằng new Date(...), JS sẽ hiểu
    // nhầm chuỗi đó là giờ LOCAL của máy người dùng (không tự quy đổi UTC ->
    // local), nên hiển thị sai giờ với người ở timezone khác UTC+0. Thêm "Z"
    // để báo rõ đây là UTC, sau đó luôn format ra giờ Việt Nam (Asia/Ho_Chi_Minh)
    // bất kể múi giờ máy người dùng đang set là gì.
    const hasTimezone = /[Zz]|[+-]\d{2}:\d{2}$/.test(value);
    const isoUtc = hasTimezone ? value : `${value}Z`;
    return new Date(isoUtc).toLocaleString('vi-VN', {
      timeZone: 'Asia/Ho_Chi_Minh',
      hour12: false,
    });
  };

  const selectedTask = useMemo(
    () => tasks.find((t) => t.id === selectedTaskId) || null,
    [tasks, selectedTaskId]
  );

  useEffect(() => {
    if (selectedTask) setTaskNameEdit(selectedTask.name);
  }, [selectedTask]);

  const assignableUsers = useMemo(
    () => users.filter((u) => u.role === 'annotator'),
    [users]
  );

  const roleLabel = (role) => ({ admin: 'Admin', reviewer: 'Reviewer', annotator: 'Annotator' }[role] || role);

  const exportUrl = (kind, id) => {
    const params = new URLSearchParams({
      token,
      include_images: exportIncludeImages ? 'true' : 'false',
    });
    return `${API_BASE}/api/${kind}/${id}/export?${params.toString()}`;
  };

  const selectedTaskJobs = useMemo(
    () => (selectedTaskId ? jobs.filter((j) => j.task_id === selectedTaskId) : []),
    [jobs, selectedTaskId]
  );

  const handleCreateUser = async (event) => {
    event.preventDefault();
    try {
      const created = await fetchJson(`${API_BASE}/api/users?token=${token}`, {
        method: 'POST',
        body: JSON.stringify(newUser),
      });
      setNewUser({ username: '', password: '', role: 'annotator', supervisor_username: '' });
      await refreshData();
      showToast(`Created user ${created.username}`);
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleCaption = () => {
    if (!currentImage) return;
    if (!canEdit && (currentImage.caption === null || currentImage.caption === undefined)) {
      showToast('Chế độ chỉ xem: không thể thêm caption');
      return;
    }
    if (currentImage.caption === null || currentImage.caption === undefined) {
      const next = annotations.map((item) =>
        item.id === currentImage.id ? { ...item, caption: '' } : item
      );
      commitChange(next, 'Caption initialized');
    }
    setTimeout(() => {
      if (captionRef.current) {
        captionRef.current.focus();
        captionRef.current.select();
      }
    }, 50);
  };

  const focusBoxField = (field) => {
    if (!selectedBoxId) {
      showToast('Chọn một Bbox trước khi dùng phím tắt này');
      return;
    }
    const refs = { ocr: boxOcrRef, caption: boxCaptionRef, class: boxClassRef };
    setTimeout(() => {
      refs[field]?.current?.focus();
      refs[field]?.current?.select?.();
    }, 30);
  };

  const deleteSelected = () => {
    if (!currentImage) return;
    if (!canEdit) {
      showToast('Chế độ chỉ xem: không thể xóa');
      return;
    }
    if (selectedBoxId) {
      const next = annotations.map((item) => {
        if (item.id !== currentImage.id) return item;
        return {
          ...item,
          bboxes: (item.bboxes || []).filter((box) => box.id !== selectedBoxId),
        };
      });
      setSelectedBoxId(null);
      commitChange(next, 'Bbox deleted');
    } else if (document.activeElement === captionRef.current) {
      const next = annotations.map((item) =>
        item.id === currentImage.id ? { ...item, caption: null } : item
      );
      commitChange(next, 'Caption cleared');
    }
  };

  const updateCaption = (value) => {
    if (!currentImage) return;
    const next = annotations.map((item) =>
      item.id === currentImage.id ? { ...item, caption: value } : item
    );
    setCaptionDraft(value);
    scheduleSave(next);
  };

  const updateSelectedBoxField = (field, value) => {
    if (!currentImage || !selectedBoxId) return;
    const next = annotations.map((item) => {
      if (item.id !== currentImage.id) return item;
      return {
        ...item,
        bboxes: (item.bboxes || []).map((box) =>
          box.id === selectedBoxId ? { ...box, [field]: value } : box
        ),
      };
    });
    scheduleSave(next);
  };

  const updateSelectedBoxCaption = (value) => {
    setBoxCaptionDraft(value);
    updateSelectedBoxField('caption', value);
  };

  const updateSelectedBoxOcr = (value) => {
    setBoxOcrDraft(value);
    updateSelectedBoxField('ocr', value);
  };

  // Chuẩn hóa 1 tên class qua backend (case-insensitive, gộp với label đã có trong
  // Task — mục 8, 12 offer.md), đồng thời thêm vào taskLabels để hiện gợi ý (datalist).
  const resolveLabelName = async (rawValue) => {
    const trimmed = (rawValue || '').trim();
    if (!trimmed) return null;
    if (!jobDetail?.task?.id) return trimmed;
    try {
      const res = await fetchJson(`${API_BASE}/api/tasks/${jobDetail.task.id}/labels/resolve?token=${token}`, {
        method: 'POST',
        body: JSON.stringify({ name: trimmed }),
      });
      const canonical = res.name;
      setTaskLabels((prev) => (prev.some((l) => l.name === canonical) ? prev : [...prev, { name: canonical }]));
      return canonical;
    } catch (err) {
      showToast('Không chuẩn hóa được class: ' + err.message);
      return trimmed;
    }
  };

  // Bbox/Segment mới tạo được gán sẵn class mặc định (DEFAULT_BOX_CLASS) — chuẩn hóa
  // qua backend để gộp đúng vào label đã tồn tại trong Task (nếu case khác nhau).
  const applyDefaultClassToBox = async (boxId, rawValue) => {
    const canonical = await resolveLabelName(rawValue);
    if (!canonical || canonical === rawValue) return;
    const next = annotations.map((item) => ({
      ...item,
      bboxes: (item.bboxes || []).map((b) => (b.id === boxId ? { ...b, class: canonical } : b)),
    }));
    setAnnotations(next);
    saveAnnotations(next);
  };

  // Class được chuẩn hóa qua backend (mục 8, 12 offer.md) khi commit (blur/Enter).
  const commitSelectedBoxClass = async (rawValue) => {
    if (!currentImage || !selectedBoxId) return;
    const canonical = await resolveLabelName(rawValue);
    setBoxClassDraft(canonical || '');
    const next = annotations.map((item) => {
      if (item.id !== currentImage.id) return item;
      return {
        ...item,
        bboxes: (item.bboxes || []).map((box) =>
          box.id === selectedBoxId ? { ...box, class: canonical } : box
        ),
      };
    });
    commitChange(next, canonical ? `Class: ${canonical}` : 'Class cleared');
  };

  const advanceJob = async () => {
    try {
      const res = await fetchJson(`${API_BASE}/api/jobs/${selectedJobId}/transition?action=Completed&token=${token}`, { method: 'POST' });
      showToast(`Job advanced to ${res.state}`);
      await exitAnnotationWorkspace();
    } catch (err) {
      showToast(err.message);
    }
  };

  const rejectJob = async () => {
    try {
      const res = await fetchJson(`${API_BASE}/api/jobs/${selectedJobId}/transition?action=Rejected&token=${token}`, { method: 'POST' });
      showToast(`Job rejected. State: ${res.state}`);
      await exitAnnotationWorkspace();
    } catch (err) {
      showToast(err.message);
    }
  };

  const handlePrevImage = () => {
    flushPendingSave();
    setCurrentIndex((prev) => Math.max(prev - 1, 0));
    setSelectedBoxId(null);
    setSegmentDraft([]);
  };

  const handleNextImage = () => {
    flushPendingSave();
    setCurrentIndex((prev) => Math.min(prev + 1, annotations.length - 1));
    setSelectedBoxId(null);
    setSegmentDraft([]);
  };

  const handleUndo = () => {
    if (history.length > 0) {
      const prev = history[history.length - 1];
      setRedoHistory((r) => [...r, annotations]);
      setAnnotations(prev);
      setHistory((h) => h.slice(0, -1));
      saveAnnotations(prev);
      showToast('Undo');
    }
  };

  const handleRedo = () => {
    if (redoHistory.length > 0) {
      const next = redoHistory[redoHistory.length - 1];
      setHistory((h) => [...h, annotations]);
      setAnnotations(next);
      setRedoHistory((r) => r.slice(0, -1));
      saveAnnotations(next);
      showToast('Redo');
    }
  };

  // ===== Segment tool =====
  const getImageLayoutRect = () => imageContainerRef.current?.getBoundingClientRect() ?? null;

  const measureStageSize = () => {
    const node = stageRef.current;
    if (!node) return;
    const w = node.clientWidth;
    const h = node.clientHeight;
    if (w > 0 && h > 0) {
      setStageSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    }
  };

  /** Mọi box chứa điểm click (nx, ny), sắp xếp nhỏ -> lớn (box nhỏ thường là object cụ thể
   *  nằm dưới box lớn như floor/table). */
  const findBoxesAtPoint = (nx, ny, boxes) =>
    (boxes || [])
      .filter((b) => nx >= b.x && nx <= b.x + b.w && ny >= b.y && ny <= b.y + b.h)
      .sort((a, b) => a.w * a.h - b.w * b.h);

  /** Mặc định chọn box nhỏ nhất; Alt/Shift+click xoay vòng; nếu box đang chọn nằm
   *  trong vùng click thì giữ nguyên để kéo đúng box đó (không bị box lớn phía trên). */
  const pickBoxAtPoint = (nx, ny, boxes, { cycle = false, currentId = null } = {}) => {
    const hits = findBoxesAtPoint(nx, ny, boxes);
    if (hits.length === 0) return null;
    if (cycle) {
      const idx = hits.findIndex((b) => b.id === currentId);
      if (idx === -1) return hits.length > 1 ? hits[1] : hits[0];
      return hits[(idx + 1) % hits.length];
    }
    if (currentId != null) {
      const selectedHit = hits.find((b) => b.id === currentId);
      if (selectedHit) return selectedHit;
    }
    return hits[0];
  };

  const clientToNormalized = (clientX, clientY) => {
    const rect = getImageLayoutRect();
    if (!rect || !rect.width || !rect.height) return null;
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
      rect,
    };
  };

  const addSegmentPointAt = (clientX, clientY) => {
    const pt = clientToNormalized(clientX, clientY);
    if (!pt) return;
    const { x, y } = pt;
    lastMousePosRef.current = { x, y };
    setSegmentDraft((prev) => [...prev, { x, y }]);
  };

  const finishSegment = () => {
    if (!canEdit) {
      setSegmentDraft([]);
      showToast('Chế độ chỉ xem: không thể tạo Segment');
      return;
    }
    if (!currentImage || segmentDraft.length < 3) {
      showToast('Cần ít nhất 3 điểm để đóng Segment (Enter)');
      return;
    }
    const xs = segmentDraft.map((p) => p.x);
    const ys = segmentDraft.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    // Vẽ Segment luôn tạo bbox MỚI, không gộp vào bbox nào đang có (offer.md mục 12).
    const newBox = {
      id: Date.now(),
      x: minX,
      y: minY,
      w: Math.max(0.005, maxX - minX),
      h: Math.max(0.005, maxY - minY),
      caption: '',
      ocr: '',
      class: DEFAULT_BOX_CLASS,
      segment: segmentDraft.map((p) => [p.x, p.y]),
    };
    const next = annotations.map((item) =>
      item.id === currentImage.id ? { ...item, bboxes: [...(item.bboxes || []), newBox] } : item
    );
    setSelectedBoxId(newBox.id);
    setSegmentDraft([]);
    commitChange(next, 'Segment created');
    applyDefaultClassToBox(newBox.id, DEFAULT_BOX_CLASS);
  };

  // Keyboard Shortcuts handler
  useEffect(() => {
    const handler = (event) => {
      if (!currentImage) return;

      // Ctrl/Cmd+S phải luôn bắt được kể cả khi đang gõ trong 1 input (caption/
      // ocr/class) — nếu không, trình duyệt sẽ nhảy ra hộp thoại "Save Page As"
      // mặc định thay vì lưu annotation theo ý người dùng. Flush luôn phần đang
      // debounce để lưu đúng ký tự vừa gõ, không đợi hết 400ms.
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        if (!canEdit) {
          showToast(`Chế độ chỉ xem: job đang được ${jobLock?.locked_by} chỉnh sửa, không thể lưu`);
          return;
        }
        if (pendingSaveRef.current) {
          flushPendingSave();
        } else {
          saveAnnotations(annotations);
        }
        showToast('Đã lưu');
        return;
      }

      const isInputFocused =
        event.target.tagName === 'INPUT' ||
        event.target.tagName === 'TEXTAREA' ||
        event.target.tagName === 'SELECT';

      if (isInputFocused) {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.target.blur();
          if (canvasRef.current) canvasRef.current.focus();
        }
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        handleUndo();
        return;
      }

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        handleRedo();
        return;
      }

      switch (event.key.toLowerCase()) {
        case 'n':
          event.preventDefault();
          handleCaption();
          break;
        case 'b':
          event.preventDefault();
          if (!canEdit) {
            showToast('Chế độ chỉ xem: không thể vẽ Bbox');
            break;
          }
          setActiveTool('bbox');
          setSegmentDraft([]);
          showToast('Tool: Bbox — kéo thả trên ảnh để vẽ');
          break;
        case 'h':
          event.preventDefault();
          setActiveTool('pan');
          setSegmentDraft([]);
          showToast('Tool: Pan — kéo ảnh để di chuyển');
          break;
        case 's':
          event.preventDefault();
          if (!canEdit) {
            showToast('Chế độ chỉ xem: không thể vẽ Segment');
            break;
          }
          if (activeTool !== 'segment') {
            setActiveTool('segment');
            setSegmentDraft([]);
            showToast('Tool: Segment — click hoặc nhấn S để thêm điểm, Enter để đóng');
          } else {
            setSegmentDraft((prev) => [...prev, lastMousePosRef.current]);
          }
          break;
        case 'enter':
          event.preventDefault();
          if (activeTool === 'segment' && segmentDraft.length > 0) {
            finishSegment();
          }
          break;
        case 'o':
          event.preventDefault();
          focusBoxField('ocr');
          break;
        case 'r':
          event.preventDefault();
          focusBoxField('caption');
          break;
        case 'c':
          event.preventDefault();
          focusBoxField('class');
          break;
        case 'd':
          event.preventDefault();
          handlePrevImage();
          break;
        case 'f':
          event.preventDefault();
          handleNextImage();
          break;
        case 'x':
          event.preventDefault();
          deleteSelected();
          break;
        case 'escape':
          event.preventDefault();
          if (segmentDraft.length > 0) {
            setSegmentDraft([]);
          } else {
            setSelectedBoxId(null);
          }
          setContextMenu(null);
          break;
        default:
          break;
      }
    };

    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [annotations, currentImage, history, redoHistory, selectedBoxId, activeTool, segmentDraft, canEdit, jobLock]);

  // Theo dõi kích thước thật của .canvas-stage (đổi khi resize cửa sổ, thu/mở
  // sidebar, v.v.) để tính lại kích thước hiển thị ảnh mỗi khi khung chứa đổi.
  // Đo lại thêm sau khi ảnh load vì lúc mount lần đầu clientWidth/Height có thể = 0
  // -> renderedImageSize null mãi -> container 0x0 -> ảnh không hiện.
  useEffect(() => {
    const node = stageRef.current;
    if (!node) return undefined;
    measureStageSize();
    const observer = new ResizeObserver(measureStageSize);
    observer.observe(node);
    const rafId = requestAnimationFrame(measureStageSize);
    const tId = window.setTimeout(measureStageSize, 50);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(rafId);
      window.clearTimeout(tId);
    };
  }, [view, selectedJobId, currentImage?.path, naturalImageSize.w, naturalImageSize.h]);

  // Reset kích thước ảnh gốc mỗi khi đổi ảnh — tránh dùng nhầm naturalSize của
  // ảnh trước đó trong lúc ảnh mới đang tải (đặc biệt dễ thấy khi 2 ảnh liên
  // tiếp có tỉ lệ khung hình khác nhau, vd ảnh ngang rồi tới ảnh dọc).
  useEffect(() => {
    setNaturalImageSize({ w: 0, h: 0 });
  }, [currentImage?.path]);

  // Cuộn danh sách box bên phải tới item đang chọn (từ canvas hoặc từ list).
  useEffect(() => {
    if (!selectedBoxId || !boxListRef.current) return;
    const el = boxListRef.current.querySelector(`[data-box-id="${selectedBoxId}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selectedBoxId, currentImage?.path]);

  useEffect(() => {
    if (activeTool !== 'segment') setSegmentCursor(null);
  }, [activeTool]);

  const isDrawTool = activeTool === 'bbox' || activeTool === 'segment';

  // Tính kích thước RENDER thật sự của ảnh: scale theo tỉ lệ NHỎ NHẤT giữa 2
  // trục (giữ đúng aspect ratio, không phóng to quá kích thước gốc — giống hệt
  // hành vi mong muốn của max-width/max-height:100%, nhưng tính tường minh bằng
  // JS nên không bị vướng lỗi CSS % height nêu trên) rồi áp thẳng làm width/height
  // (px) của <img> — .image-container (inline-block) sẽ tự khít theo đúng kích
  // thước đó, không còn phụ thuộc CSS percentage nào nữa.
  const renderedImageSize = useMemo(() => {
    if (!naturalImageSize.w || !naturalImageSize.h || !stageSize.w || !stageSize.h) {
      return null;
    }
    const scale = Math.min(1, stageSize.w / naturalImageSize.w, stageSize.h / naturalImageSize.h);
    return { w: naturalImageSize.w * scale, h: naturalImageSize.h * scale };
  }, [naturalImageSize, stageSize]);

  // Lăn chuột để zoom Canvas (cần listener non-passive để preventDefault)
  // Phụ thuộc vào `view`/`selectedJobId` vì canvas-panel chỉ được mount khi ở
  // màn hình "annotate" — nếu deps rỗng, effect chạy 1 lần lúc canvasRef.current
  // còn null (đang ở dashboard/tasks) và sẽ không bao giờ gắn lại listener nữa.
  useEffect(() => {
    const node = canvasRef.current;
    if (!node) return undefined;
    const handleWheel = (e) => {
      e.preventDefault();
      setZoom((z) => Math.min(3, Math.max(0.5, +(z + (e.deltaY < 0 ? 0.1 : -0.1)).toFixed(2))));
    };
    node.addEventListener('wheel', handleWheel, { passive: false });
    return () => node.removeEventListener('wheel', handleWheel);
  }, [view, selectedJobId]);

  // Close context menu on outside click
  useEffect(() => {
    if (!contextMenu) return undefined;
    const close = () => setContextMenu(null);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [contextMenu]);

  // Click ra ngoài canvas / sidebar list sẽ bỏ chọn box.
  // Không xử lý trên .image-container: click xuyên qua box (pointer-events: none)
  // vẫn phải do handleStageMouseDown chọn box, không được clear ngay sau đó.
  useEffect(() => {
    const handleGlobalMouseDown = (e) => {
      if (
        e.target.closest('.box-overlay') ||
        e.target.closest('.context-menu') ||
        e.target.closest('.caption-bar') ||
        e.target.closest('.canvas-panel') ||
        e.target.closest('.props-panel') ||
        e.target.closest('.tool-panel')
      ) {
        return;
      }
      setSelectedBoxId(null);
      setContextMenu(null);
    };
    window.addEventListener('mousedown', handleGlobalMouseDown);
    return () => window.removeEventListener('mousedown', handleGlobalMouseDown);
  }, []);

  // Drag and Resize handlers for Canvas boxes
  const beginBoxDrag = (e, target, action, rect) => {
    setSelectedBoxId(target.id);
    setContextMenu(null);
    if (!canEdit) return;
    initialAnnosRef.current = annotations;
    setDragState({
      boxId: target.id,
      action,
      startX: e.clientX,
      startY: e.clientY,
      boxX: target.x,
      boxY: target.y,
      boxW: target.w,
      boxH: target.h,
      boxSegment: target.segment || [],
      imgWidth: rect.width,
      imgHeight: rect.height,
    });
  };

  /** Chọn box tại điểm click (click xuyên qua overlay không chọn được). */
  const selectBoxAtPoint = (e, { cycle = false } = {}) => {
    const pt = clientToNormalized(e.clientX, e.clientY);
    if (!pt) return null;
    const { x: nx, y: ny, rect } = pt;
    const hits = findBoxesAtPoint(nx, ny, currentImage?.bboxes);
    if (hits.length === 0) {
      setSelectedBoxId(null);
      setContextMenu(null);
      e.stopPropagation();
      return null;
    }
    const target = pickBoxAtPoint(nx, ny, currentImage?.bboxes, { cycle, currentId: selectedBoxId });
    if (cycle && hits.length > 1) {
      showToast(`Chọn box: ${target.class || target.id} (Alt/Shift+click để đổi box khác)`);
    }
    e.preventDefault();
    e.stopPropagation();
    beginBoxDrag(e, target, 'move', rect);
    return target;
  };

  const handleBoxMouseDown = (e, box, action) => {
    e.stopPropagation();
    e.preventDefault();
    const pt = clientToNormalized(e.clientX, e.clientY);
    if (!pt) return;
    const { x: nx, y: ny, rect } = pt;
    const cycle = e.altKey || e.shiftKey;
    const target =
      pickBoxAtPoint(nx, ny, currentImage?.bboxes, { cycle, currentId: selectedBoxId }) || box;
    if (cycle && findBoxesAtPoint(nx, ny, currentImage?.bboxes).length > 1) {
      showToast(`Chọn box: ${target.class || target.id} (Alt/Shift+click để đổi box khác)`);
    }
    beginBoxDrag(e, target, action, rect);
  };

  const handleBoxContextMenu = (e, box) => {
    e.preventDefault();
    e.stopPropagation();
    const pt = clientToNormalized(e.clientX, e.clientY);
    const target =
      (pt && pickBoxAtPoint(pt.x, pt.y, currentImage?.bboxes, { cycle: e.altKey || e.shiftKey, currentId: selectedBoxId })) ||
      box;
    setSelectedBoxId(target.id);
    setContextMenu({ x: e.clientX, y: e.clientY, boxId: target.id });
  };

  const handleStageContextMenu = (e) => {
    if (!currentImage || isDrawTool) return;
    const pt = clientToNormalized(e.clientX, e.clientY);
    if (!pt) return;
    const target = pickBoxAtPoint(pt.x, pt.y, currentImage?.bboxes, {
      cycle: e.altKey || e.shiftKey,
      currentId: selectedBoxId,
    });
    if (!target) return;
    e.preventDefault();
    setSelectedBoxId(target.id);
    setContextMenu({ x: e.clientX, y: e.clientY, boxId: target.id });
  };

  // Click / Drag trên Canvas: vẽ Bbox (drag), thêm điểm Segment (click), hoặc kéo ảnh (Pan)
  const handleStageMouseDown = (e) => {
    if (!currentImage) return;
    const layoutRect = getImageLayoutRect();
    if (!layoutRect || !layoutRect.width || !layoutRect.height) return;
    // Chế độ vẽ: box overlay tắt pointer-events. Pan: chỉ box đang chọn bắt chuột.
    if (!isDrawTool && activeTool !== 'pan' && e.target.closest('.box-overlay')) return;

    if (activeTool === 'pan') {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        setPanState({ startX: e.clientX, startY: e.clientY, originX: panOffset.x, originY: panOffset.y });
        return;
      }
      selectBoxAtPoint(e, { cycle: e.altKey || e.shiftKey });
      return;
    }

    // Pan (xem/di chuyển ảnh) luôn được phép; vẽ Bbox/Segment thì không nếu
    // đang ở chế độ chỉ xem (job bị người khác giữ lock).
    if (!canEdit) return;

    if (activeTool === 'segment') {
      e.preventDefault();
      addSegmentPointAt(e.clientX, e.clientY);
      return;
    }

    if (activeTool !== 'bbox' || dragState) return;

    e.preventDefault();

    const startXNorm = Math.max(0, Math.min(1, (e.clientX - layoutRect.left) / layoutRect.width));
    const startYNorm = Math.max(0, Math.min(1, (e.clientY - layoutRect.top) / layoutRect.height));

    initialAnnosRef.current = annotations;
    setDrawState({
      startX: e.clientX,
      startY: e.clientY,
      startXNorm,
      startYNorm,
      rect: layoutRect,
    });
  };

  const handleStageMouseMove = (e) => {
    const pt = clientToNormalized(e.clientX, e.clientY);
    if (!pt) return;
    lastMousePosRef.current = { x: pt.x, y: pt.y };
    if (activeTool === 'segment') {
      setSegmentCursor({ x: pt.x, y: pt.y });
    }
    if (activeTool === 'pan') {
      setPanModifier(e.ctrlKey || e.metaKey);
    }
  };

  useEffect(() => {
    if (!panState) return undefined;
    const handleMouseMove = (e) => {
      setPanOffset({
        x: panState.originX + (e.clientX - panState.startX),
        y: panState.originY + (e.clientY - panState.startY),
      });
    };
    const handleMouseUp = () => setPanState(null);
    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [panState]);

  useEffect(() => {
    if (dragState) {
      const handleMouseMove = (e) => {
        const dx = (e.clientX - dragState.startX) / dragState.imgWidth;
        const dy = (e.clientY - dragState.startY) / dragState.imgHeight;

        const next = annotations.map((item) => {
          if (item.id !== currentImage.id) return item;
          return {
            ...item,
            bboxes: (item.bboxes || []).map((b) => {
              if (b.id !== dragState.boxId) return b;
              if (dragState.action === 'move') {
                const x = Math.max(0, Math.min(1 - dragState.boxW, dragState.boxX + dx));
                const y = Math.max(0, Math.min(1 - dragState.boxH, dragState.boxY + dy));
                // Segment phải di chuyển theo box: dịch mọi điểm theo đúng độ lệch
                // (tính từ vị trí GỐC lúc bắt đầu kéo) chứ không cộng dồn mỗi bước.
                const shiftX = x - dragState.boxX;
                const shiftY = y - dragState.boxY;
                const segment = dragState.boxSegment.length
                  ? dragState.boxSegment.map(([sx, sy]) => [sx + shiftX, sy + shiftY])
                  : b.segment;
                return { ...b, x, y, segment };
              } else if (dragState.action === 'resize') {
                const w = Math.max(0.01, Math.min(1 - dragState.boxX, dragState.boxW + dx));
                const h = Math.max(0.01, Math.min(1 - dragState.boxY, dragState.boxH + dy));
                return { ...b, w, h };
              }
              return b;
            }),
          };
        });
        setAnnotations(next);
      };

      const handleMouseUp = () => {
        if (initialAnnosRef.current) {
          setHistory((prev) => [...prev, initialAnnosRef.current]);
          setRedoHistory([]);
        }
        saveAnnotations(annotations);
        setDragState(null);
      };

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      return () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };
    }

    if (drawState) {
      const handleMouseMove = (e) => {
        const dx = (e.clientX - drawState.startX) / drawState.rect.width;
        const dy = (e.clientY - drawState.startY) / drawState.rect.height;

        const x = dx >= 0 ? drawState.startXNorm : Math.max(0, drawState.startXNorm + dx);
        const y = dy >= 0 ? drawState.startYNorm : Math.max(0, drawState.startYNorm + dy);
        const w = Math.min(1 - x, Math.abs(dx));
        const h = Math.min(1 - y, Math.abs(dy));

        setTempBox({ x, y, w, h });
      };

      const handleMouseUp = () => {
        if (tempBox && tempBox.w > 0.01 && tempBox.h > 0.01) {
          const newBox = {
            id: Date.now(),
            x: tempBox.x,
            y: tempBox.y,
            w: tempBox.w,
            h: tempBox.h,
            caption: '',
            ocr: '',
            class: DEFAULT_BOX_CLASS,
            segment: [],
          };
          const next = annotations.map((item) =>
            item.id === currentImage.id ? { ...item, bboxes: [...(item.bboxes || []), newBox] } : item
          );
          setSelectedBoxId(newBox.id);
          commitChange(next, 'Bbox created');
          applyDefaultClassToBox(newBox.id, DEFAULT_BOX_CLASS);
        }
        setDrawState(null);
        setTempBox(null);
      };

      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      return () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };
    }
    return undefined;
  }, [dragState, drawState, tempBox, annotations]);

  const shellClass = `app-shell${sidebarCollapsed ? ' sidebar-collapsed' : ''}`;
  const sidebarClass = `sidebar${sidebarCollapsed ? ' collapsed' : ''}`;

  const renderSidebarFooter = ({ showAdmin = false } = {}) => (
    <div className="sidebar-footer">
      {showAdmin && user?.role === 'admin' && (
        <button
          type="button"
          className="sidebar-btn sidebar-admin-btn"
          onClick={() => setShowAdminModal(true)}
          title="Admin Settings"
        >
          <span className="sidebar-btn-icon" aria-hidden="true">⚙</span>
          {!sidebarCollapsed && <span>Admin Settings</span>}
        </button>
      )}
      <button
        type="button"
        className="sidebar-toggle"
        onClick={() => setSidebarCollapsed((v) => !v)}
        title={sidebarCollapsed ? 'Mở rộng sidebar' : 'Thu gọn sidebar'}
      >
        <span className="sidebar-btn-icon" aria-hidden="true">{sidebarCollapsed ? '»' : '«'}</span>
        {!sidebarCollapsed && <span>{sidebarCollapsed ? 'Mở rộng' : 'Thu gọn'}</span>}
      </button>
      <button type="button" className="btn-logout" onClick={handleLogout} title="Sign Out">
        {sidebarCollapsed ? '⎋' : 'Sign Out'}
      </button>
    </div>
  );

  if (!token) {
    return (
      <div className="login-shell">
        <form className="login-card" onSubmit={handleLogin}>
          <h1>Image Captioning</h1>
          <div className="login-subtitle">Sign in to start annotation workspace</div>
          <input name="username" placeholder="Username" autoComplete="username" required />
          <input name="password" type="password" placeholder="Password" autoComplete="current-password" required />
          <button type="submit">Login</button>
        </form>
        {message && <div className="toast">{message}</div>}
      </div>
    );
  }

  if (view === 'tasks' || view === 'task-detail') {
    return (
      <div className={shellClass}>
        <aside className={sidebarClass}>
          <div className="sidebar-header">
            <h2 className="sidebar-brand">Admin</h2>
          </div>
          <div className="sidebar-user">
            <span>{user?.username}</span>
            <span className="user-badge">{roleLabel(user?.role)}</span>
          </div>

          <div className="sidebar-section" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            <div className="sidebar-section-title">Tasks ({tasks.length})</div>
            {tasks.length ? tasks.map((task) => (
              <button
                key={task.id}
                className={`sidebar-btn ${selectedTaskId === task.id && view === 'task-detail' ? 'active' : ''}`}
                onClick={() => {
                  setSelectedTaskId(task.id);
                  setView('task-detail');
                }}
              >
                <span>{taskLabel(task)}</span>
                <span className="job-count-badge">{task.job_num} jobs</span>
              </button>
            )) : (
              <div className="sidebar-note">Chưa có task. Nhấn Tạo Task để import dataset.</div>
            )}
          </div>

          {renderSidebarFooter({ showAdmin: true })}
        </aside>

        <main className="workspace">
          <header className="topbar">
            {view === 'task-detail' && (
              <button className="topbar-btn" onClick={() => { setView('tasks'); setSelectedTaskId(null); }}>
                ← Danh sách Task
              </button>
            )}
            <span className="topbar-title">
              {view === 'tasks' ? 'Quản lý Task' : (selectedTask ? taskLabel(selectedTask) : 'Task')}
            </span>
            {view === 'task-detail' && selectedTask && (
              <>
                <span className="topbar-sep">·</span>
                <span className="topbar-sub">{selectedTask.job_num} jobs · cập nhật {formatDate(selectedTask.last_update)}</span>
              </>
            )}
            {view === 'tasks' && (
              <div className="topbar-right">
                <button
                  className="topbar-btn primary"
                  disabled={isImportingTask}
                  onClick={() => setShowCreateTaskForm((v) => !v)}
                >
                  {showCreateTaskForm ? 'Đóng form' : '+ Tạo Task'}
                </button>
              </div>
            )}
            {view === 'task-detail' && selectedTask && (
              <div className="topbar-right export-controls">
                <label className="export-toggle">
                  <input type="checkbox" checked={exportIncludeImages} onChange={(e) => setExportIncludeImages(e.target.checked)} />
                  Kèm ảnh khi export
                </label>
                <button
                  className="topbar-btn"
                  disabled={isImportingLabels}
                  onClick={() => setShowImportLabelsForm((v) => !v)}
                >
                  {showImportLabelsForm ? 'Đóng form' : 'Import Labels'}
                </button>
                <button className="topbar-btn danger" onClick={handleDeleteTask}>Xóa Task</button>
                <button className="topbar-btn" onClick={() => window.open(exportUrl('tasks', selectedTask.id))}>
                  Export Task
                </button>
              </div>
            )}
          </header>

          <section className="dashboard-panel">
            {view === 'tasks' && (
              <>
                {showCreateTaskForm && (
                  <form onSubmit={handleImportDataset} className="admin-card inline-card import-card">
                    <h4>Tạo Task & Import Dataset</h4>
                    <div className="import-mode-tabs">
                      <button
                        type="button"
                        className={`topbar-btn ${importSourceType === 'mount' ? 'primary' : ''}`}
                        disabled={isImportingTask}
                        onClick={() => setImportSourceType('mount')}
                      >
                        Từ mydataset (mount)
                      </button>
                      <button
                        type="button"
                        className={`topbar-btn ${importSourceType === 'zip' ? 'primary' : ''}`}
                        disabled={isImportingTask}
                        onClick={() => setImportSourceType('zip')}
                      >
                        Upload ZIP
                      </button>
                    </div>
                    <div className="mount-hint">
                      Host: <code>{mountInfo.host_path_hint}</code> → Container: <code>{mountInfo.container_path}</code>
                    </div>
                    <div className="inline-form-row">
                      <input
                        type="number"
                        min="1"
                        value={importChunkSize}
                        onChange={(e) => setImportChunkSize(e.target.value)}
                        placeholder="Chunk size (ảnh/job)"
                        disabled={isImportingTask}
                        required
                      />
                      {importSourceType === 'mount' ? (
                        <select value={importMountPath} onChange={(e) => setImportMountPath(e.target.value)} disabled={isImportingTask} required>
                          <option value="">Chọn dataset trong mydataset...</option>
                          {mountInfo.datasets.map((ds) => (
                            <option key={ds.relative_path} value={ds.relative_path}>
                              {ds.name} ({ds.image_count} ảnh{ds.has_annos ? ', có annos' : ''})
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input type="file" accept=".zip" onChange={(e) => setImportFile(e.target.files?.[0] || null)} disabled={isImportingTask} required />
                      )}
                      <button type="submit" className="topbar-btn primary" disabled={isImportingTask}>
                        {isImportingTask ? (
                          <>
                            <span className="btn-spinner" /> Đang tải lên...
                          </>
                        ) : (
                          'Tạo & Import'
                        )}
                      </button>
                    </div>
                    {isImportingTask && (
                      <div className="import-progress-note">
                        Đang tải lên và xử lý dataset — với dataset lớn có thể mất vài phút, vui lòng không đóng tab hoặc bấm lại.
                      </div>
                    )}
                  </form>
                )}

                <div className="dashboard-section-header">
                  <h3>Danh sách Task</h3>
                  <span className="topbar-sub">{tasks.length} task{tasks.length !== 1 ? 's' : ''}</span>
                </div>

                {tasks.length ? (
                  <div className="jobs-table-wrap">
                    <table className="jobs-table">
                      <thead>
                        <tr>
                          <th>Task</th>
                          <th>Jobs</th>
                          <th>Cập nhật</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {tasks.map((task) => (
                          <tr key={task.id}>
                            <td>{taskLabel(task)}</td>
                            <td>{task.job_num}</td>
                            <td className="cell-muted">{formatDate(task.last_update)}</td>
                            <td className="cell-actions">
                              <button className="topbar-btn primary" onClick={() => { setSelectedTaskId(task.id); setView('task-detail'); }}>
                                Mở
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="dashboard-note">Chưa có task. Nhấn "+ Tạo Task" để import dataset và chia job.</div>
                )}
              </>
            )}

            {view === 'task-detail' && selectedTask && (
              <>
                <div className="task-name-row">
                  <input value={taskNameEdit} onChange={(e) => setTaskNameEdit(e.target.value)} placeholder="Tên task" />
                  <button type="button" className="topbar-btn" onClick={handleUpdateTaskName}>Lưu tên</button>
                </div>

                {showImportLabelsForm && (
                  <form onSubmit={handleImportLabels} className="admin-card inline-card import-card">
                    <h4>Import Labels vào {taskLabel(selectedTask)}</h4>
                    <div className="mount-hint">
                      Chỉ import file <code>annos.json</code> (hoặc ZIP chứa nó) để gán caption/bbox cho ảnh đã có sẵn trong task theo tên file. Không cần kèm ảnh.
                    </div>
                    <div className="inline-form-row">
                      <input
                        type="file"
                        accept=".json,.zip"
                        onChange={(e) => setLabelsFile(e.target.files?.[0] || null)}
                        disabled={isImportingLabels}
                        required
                      />
                      <button type="submit" className="topbar-btn primary" disabled={isImportingLabels}>
                        {isImportingLabels ? (
                          <>
                            <span className="btn-spinner" /> Đang tải lên...
                          </>
                        ) : (
                          'Import Labels'
                        )}
                      </button>
                    </div>
                    {isImportingLabels && (
                      <div className="import-progress-note">
                        Đang tải lên và xử lý labels — vui lòng không đóng tab hoặc bấm lại.
                      </div>
                    )}
                  </form>
                )}

                <div className="dashboard-section-header">
                  <h3>Jobs trong {taskLabel(selectedTask)}</h3>
                </div>

                {selectedTaskJobs.length ? (
                  <div className="jobs-table-wrap">
                    <table className="jobs-table">
                      <thead>
                        <tr>
                          <th>Job</th>
                          <th>Assignee</th>
                          <th>State</th>
                          <th>Action</th>
                          <th>Lock</th>
                          <th>Cập nhật</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedTaskJobs.map((job) => (
                          <tr key={job.id}>
                            <td>#{job.id}</td>
                            <td>
                              <select className="assignee-select" value={job.assignee_username || ''} onChange={(e) => handleUpdateAssignee(job.id, e.target.value)}>
                                <option value="">—</option>
                                {assignableUsers.map((u) => (
                                  <option key={u.username} value={u.username}>{u.username}</option>
                                ))}
                              </select>
                            </td>
                            <td><span className={`job-state state-${job.state.toLowerCase()}`}>{job.state}</span></td>
                            <td>{job.action}</td>
                            <td>{job.is_locked ? `🔒 ${job.locked_by}` : '—'}</td>
                            <td className="cell-muted">{formatDate(job.last_update)}</td>
                            <td className="cell-actions">
                              <button className="topbar-btn primary" onClick={() => openJob(job.id, job.task_id)}>Mở</button>
                              <button className="topbar-btn" onClick={() => window.open(exportUrl('jobs', job.id))}>Export</button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="dashboard-note">Task này chưa có job.</div>
                )}
              </>
            )}

            {view === 'task-detail' && !selectedTask && (
              <div className="dashboard-note">Chọn một task ở sidebar để xem jobs.</div>
            )}

            {message && <div className="toast">{message}</div>}
          </section>
        </main>

        {showAdminModal && (
          <div className="admin-overlay" onClick={() => setShowAdminModal(false)}>
            <div className="admin-modal" onClick={(e) => e.stopPropagation()}>
              <div className="admin-modal-header">
                <h2>Quản lý Users</h2>
                <button className="admin-close" onClick={() => setShowAdminModal(false)}>×</button>
              </div>
              <div className="admin-body">
                <form onSubmit={handleCreateUser} className="admin-card">
                  <h4>Tạo User</h4>
                  <input value={newUser.username} onChange={(e) => setNewUser({ ...newUser, username: e.target.value })} placeholder="Username" required />
                  <input type="password" value={newUser.password} onChange={(e) => setNewUser({ ...newUser, password: e.target.value })} placeholder="Password" required />
                  <select value={newUser.role} onChange={(e) => setNewUser({ ...newUser, role: e.target.value })}>
                    <option value="annotator">Annotator</option>
                    <option value="reviewer">Reviewer</option>
                    <option value="admin">Admin</option>
                  </select>
                  <input value={newUser.supervisor_username} onChange={(e) => setNewUser({ ...newUser, supervisor_username: e.target.value })} placeholder="Supervisor username" />
                  <button type="submit">Tạo User</button>
                </form>
                <div className="admin-users-title">System Users</div>
                <div className="user-list">
                  {users.map((u) => (
                    <span key={u.username} className="user-chip">{u.username} ({roleLabel(u.role)})</span>
                  ))}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  if (view === 'dashboard') {
    return (
      <div className={shellClass}>
        <aside className={sidebarClass}>
          <div className="sidebar-header">
            <h2 className="sidebar-brand">Dashboard</h2>
          </div>
          <div className="sidebar-user">
            <span>{user?.username}</span>
            <span className="user-badge">{roleLabel(user?.role)}</span>
          </div>

          <div className="sidebar-section" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
            <div className="sidebar-section-title">Jobs được giao ({jobs.length})</div>
            {jobs.length ? jobs.map((job) => (
              <button key={job.id} className="sidebar-btn" onClick={() => openJob(job.id, job.task_id)}>
                <span>Job #{job.id}</span>
                <span className={`job-state state-${job.state.toLowerCase()}`}>{job.state}</span>
              </button>
            )) : (
              <div className="sidebar-note">Chưa có job nào được giao.</div>
            )}
          </div>

          {renderSidebarFooter({ showAdmin: true })}
        </aside>

        <main className="workspace">
          <header className="topbar">
            <span className="topbar-title">Jobs được giao</span>
          </header>

          <section className="dashboard-panel">
            <div className="dashboard-section-header">
              <h3>Danh sách Jobs</h3>
              <span className="topbar-sub">{jobs.length} job{jobs.length !== 1 ? 's' : ''}</span>
            </div>

            {jobs.length ? (
              <div className="jobs-table-wrap">
                <table className="jobs-table">
                  <thead>
                    <tr>
                      <th>Task</th>
                      <th>Job</th>
                      <th>Assignee</th>
                      <th>State</th>
                      <th>Action</th>
                      <th>Cập nhật</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {jobs.map((job) => (
                      <tr key={job.id}>
                        <td>{jobTaskMap[job.task_id] || `Task #${job.task_id}`}</td>
                        <td>#{job.id}</td>
                        <td>{job.assignee_username || '—'}</td>
                        <td><span className={`job-state state-${job.state.toLowerCase()}`}>{job.state}</span></td>
                        <td>{job.action}</td>
                        <td className="cell-muted">{formatDate(job.last_update)}</td>
                        <td className="cell-actions">
                          <button className="topbar-btn primary" onClick={() => openJob(job.id, job.task_id)}>Mở</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="dashboard-note">Bạn chưa được giao job nào. Liên hệ admin để được assign.</div>
            )}

            {message && <div className="toast">{message}</div>}
          </section>
        </main>
      </div>
    );
  }

  return (
    <div className={shellClass}>
      {/* Sidebar Panel */}
      <aside className={sidebarClass}>
        <div className="sidebar-header">
          <h2 className="sidebar-brand">Image Captioning</h2>
        </div>
        <div className="sidebar-user">
          <span>{user?.username}</span>
          <span className="user-badge">{roleLabel(user?.role)}</span>
        </div>

        <div className="sidebar-section" style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}>
          {user?.role === 'admin' ? (
            <>
              <div className="sidebar-section-title">Tasks</div>
              {tasks.map((task) => (
                <button
                  key={task.id}
                  className={`sidebar-btn ${selectedTaskId === task.id ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedTaskId(task.id);
                    setSelectedJobId(null);
                  }}
                >
                  {taskLabel(task)}
                </button>
              ))}

              <div className="sidebar-section-title" style={{ marginTop: '1.2rem' }}>Jobs</div>
              {jobs
                .filter((job) => !selectedTaskId || job.task_id === selectedTaskId)
                .map((job) => (
                  <button
                    key={job.id}
                    className={`sidebar-btn ${selectedJobId === job.id ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedJobId(job.id);
                      setJobLoadNonce((n) => n + 1);
                    }}
                  >
                    <span>Job #{job.id}</span>
                    <span className={`job-state state-${job.state.toLowerCase()}`}>{job.state}</span>
                  </button>
                ))}
            </>
          ) : (
            <>
              <div className="sidebar-section-title">Jobs được giao</div>
              {jobs.map((job) => (
                <button
                  key={job.id}
                  className={`sidebar-btn ${selectedJobId === job.id ? 'active' : ''}`}
                  onClick={() => {
                    setSelectedTaskId(job.task_id);
                    setSelectedJobId(job.id);
                    setJobLoadNonce((n) => n + 1);
                  }}
                >
                  <span>{jobTaskMap[job.task_id] || `Task #${job.task_id}`} · #{job.id}</span>
                  <span className={`job-state state-${job.state.toLowerCase()}`}>{job.state}</span>
                </button>
              ))}
            </>
          )}
        </div>

        {renderSidebarFooter({ showAdmin: true })}
      </aside>

      {/* Main Workspace */}
      <main className="workspace">
        {/* Top Header Bar */}
        <header className="topbar">
          <button className="topbar-btn" onClick={exitAnnotationWorkspace}>
            ← Dashboard
          </button>
          <span className="topbar-title">{jobDetail?.task ? taskLabel(jobDetail.task) : 'No Task Selected'}</span>
          <span className="topbar-sep">/</span>
          <span className="topbar-sub">Job #{selectedJobId || '—'}</span>
          {currentImage && (
            <>
              <span className="topbar-sep">/</span>
              <span className="topbar-sub topbar-image-name" title={filenameFromPath(currentImage.path)}>
                {filenameFromPath(currentImage.path)}
              </span>
            </>
          )}
          {jobDetail?.job?.is_locked && (
            <span
              style={
                canEdit
                  ? { fontSize: '.75rem', color: 'var(--warning)', background: 'rgba(245,158,11,0.1)', padding: '.2rem .5rem', borderRadius: '4px' }
                  : { fontSize: '.75rem', color: 'var(--danger)', background: 'rgba(239,68,68,0.12)', padding: '.2rem .5rem', borderRadius: '4px', fontWeight: 600 }
              }
            >
              {canEdit ? `Locked by ${jobDetail.job.locked_by}` : `🔒 Chỉ xem — ${jobDetail.job.locked_by} đang chỉnh sửa`}
            </span>
          )}
          {!canEdit && (
            <button
              className="topbar-btn"
              style={{ fontSize: '.75rem' }}
              onClick={() => setJobLoadNonce((n) => n + 1)}
              title="Kiểm tra lại xem lock đã được nhả chưa"
            >
              ⟳ Thử lại
            </button>
          )}

          <div className="topbar-right">
            <button className="topbar-btn" onClick={handlePrevImage} disabled={currentIndex === 0}>
              ◀ Previous (D)
            </button>
            <button className="topbar-btn" onClick={handleNextImage} disabled={currentIndex === annotations.length - 1}>
              Next (F) ▶
            </button>
            <button className="topbar-btn" onClick={handleUndo} disabled={history.length === 0 || !canEdit}>
              Undo (Ctrl+Z)
            </button>
            <button className="topbar-btn" onClick={handleRedo} disabled={redoHistory.length === 0 || !canEdit}>
              Redo (Ctrl+Y)
            </button>
          </div>
        </header>

        {/* Content Body */}
        <div className="workspace-body">
          {/* Thumbnail/Image Selector */}
          <div className="image-list">
            <div className="image-list-header">Images ({annotations.length})</div>
            {annotations.map((image, index) => (
              <button
                key={image.id}
                className={`img-thumb-btn ${index === currentIndex ? 'active' : ''}`}
                onClick={() => {
                  flushPendingSave();
                  setCurrentIndex(index);
                  setSelectedBoxId(null);
                  setSegmentDraft([]);
                }}
              >
                <span className="img-idx">{index + 1}</span>
                <span style={{ textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                  {filenameFromPath(image.path)}
                </span>
              </button>
            ))}
          </div>

          {/* Canvas area */}
          <div className="canvas-panel" tabIndex={0} ref={canvasRef}>
            {currentImage ? (
              <div className="canvas-stage" ref={stageRef}>
                <div
                  ref={imageContainerRef}
                  className={`image-container${renderedImageSize ? '' : ' image-container--pending'}${isDrawTool ? ' image-container--draw-mode' : ''}`}
                  onMouseDown={handleStageMouseDown}
                  onMouseMove={handleStageMouseMove}
                  onContextMenu={handleStageContextMenu}
                  style={{
                    cursor: drawState || activeTool === 'bbox'
                      ? 'crosshair'
                      : activeTool === 'segment'
                      ? 'copy'
                      : activeTool === 'pan'
                      ? (panState ? 'grabbing' : (panModifier ? 'grab' : 'default'))
                      : 'default',
                    transform: `translate(${panOffset.x}px, ${panOffset.y}px) scale(${zoom})`,
                    ...(renderedImageSize
                      ? { width: `${renderedImageSize.w}px`, height: `${renderedImageSize.h}px` }
                      : {}),
                  }}
                >
                  <img
                    ref={imageRef}
                    src={`${API_BASE}/api/jobs/${selectedJobId}/image/${filenameFromPath(currentImage.path)}?token=${token}`}
                    alt={filenameFromPath(currentImage.path)}
                    draggable={false}
                    onLoad={(e) => setNaturalImageSize({ w: e.target.naturalWidth, h: e.target.naturalHeight })}
                  />
                  {visibleBoxes.map((box) => {
                    const color = classColor(box.class);
                    return (
                      <div
                        key={box.id}
                        className={`box-overlay ${selectedBoxId === box.id ? 'selected' : ''}`}
                        style={{
                          left: `${box.x * 100}%`,
                          top: `${box.y * 100}%`,
                          width: `${box.w * 100}%`,
                          height: `${box.h * 100}%`,
                          borderWidth: `${1.75 / zoom}px`,
                          ...(color
                            ? {
                                '--box-color': color,
                                '--box-bg': hexToRgba(color, 0.1),
                                '--box-bg-hover': hexToRgba(color, 0.22),
                              }
                            : {}),
                        }}
                        onMouseDown={
                          selectedBoxId === box.id && !isDrawTool
                            ? (e) => handleBoxMouseDown(e, box, 'move')
                            : undefined
                        }
                        onContextMenu={(e) => handleBoxContextMenu(e, box)}
                      >
                        {box.class && (
                          <span className="box-class-tag" style={color ? { background: color } : undefined}>
                            {box.class}
                          </span>
                        )}
                        {(box.caption || box.ocr) && (
                          <span className="box-caption">{box.caption || box.ocr}</span>
                        )}
                        {/* Point (resize handle) chỉ hiện khi box đang được chọn */}
                        {selectedBoxId === box.id && (
                          <div
                            className="box-resize-handle"
                            style={{ width: `${10 / zoom}px`, height: `${10 / zoom}px` }}
                            onMouseDown={(e) => handleBoxMouseDown(e, box, 'resize')}
                          />
                        )}
                      </div>
                    );
                  })}

                  {/* Segment đã chọn (viền + point) — nằm dưới lớp vẽ */}
                  <svg className="segment-overlay" viewBox="0 0 100 100" preserveAspectRatio="none">
                    {(currentImage.bboxes || [])
                      .filter((b) => b.id === selectedBoxId && b.segment && b.segment.length > 1)
                      .map((b) => {
                        const color = classColor(b.class) || '#22c55e';
                        return (
                          <polygon
                            key={`seg-${b.id}`}
                            points={b.segment.map((p) => `${p[0] * 100},${p[1] * 100}`).join(' ')}
                            className="segment-poly segment-poly-selected"
                            style={{ stroke: color, fill: hexToRgba(color, 0.15) }}
                          />
                        );
                      })}
                  </svg>

                  {(currentImage.bboxes || [])
                    .filter((b) => b.id === selectedBoxId && b.segment && b.segment.length > 1)
                    .flatMap((b) =>
                      b.segment.map((p, i) => (
                        <div
                          key={`selpt-${b.id}-${i}`}
                          className="segment-point-handle selected-point"
                          style={{
                            left: `${p[0] * 100}%`,
                            top: `${p[1] * 100}%`,
                            width: `${SEGMENT_POINT_PX / zoom}px`,
                            height: `${SEGMENT_POINT_PX / zoom}px`,
                          }}
                        />
                      ))
                    )}

                  {isDrawTool && canEdit && <div className="draw-capture-layer" aria-hidden="true" />}

                  {/* Draft segment: render TRÊN draw-capture-layer để luôn thấy khi đang vẽ */}
                  {segmentDraft.length > 0 && (
                    <svg className="segment-overlay segment-draft-layer" viewBox="0 0 100 100" preserveAspectRatio="none">
                      <polyline
                        points={[...segmentDraft, ...(segmentCursor ? [segmentCursor] : [])]
                          .map((p) => `${p.x * 100},${p.y * 100}`)
                          .join(' ')}
                        className="segment-draft"
                      />
                    </svg>
                  )}
                  {segmentDraft.map((p, i) => (
                    <div
                      key={`draft-pt-${i}`}
                      className="segment-point-handle segment-draft-layer"
                      style={{
                        left: `${p.x * 100}%`,
                        top: `${p.y * 100}%`,
                        width: `${SEGMENT_POINT_PX / zoom}px`,
                        height: `${SEGMENT_POINT_PX / zoom}px`,
                      }}
                    />
                  ))}

                  {/* Temporary preview box while drawing */}
                  {tempBox && (
                    <div
                      className="box-overlay box-overlay-preview"
                      style={{
                        left: `${tempBox.x * 100}%`,
                        top: `${tempBox.y * 100}%`,
                        width: `${tempBox.w * 100}%`,
                        height: `${tempBox.h * 100}%`,
                        border: '2px dashed #f59e0b',
                        background: 'rgba(245,158,11,0.06)',
                      }}
                    />
                  )}
                </div>
              </div>
            ) : (
              <div className="canvas-empty">
                <div className="canvas-empty-icon">🖼️</div>
                <div>Please select a Job or Task to start annotating</div>
              </div>
            )}
          </div>

          {/* Properties / Actions Sidebar */}
          <aside className="props-panel">
            <div className="props-header">Workflow Details</div>
            <div className="props-body">
              <div className="prop-field">
                <span className="prop-label">Assignee</span>
                <span className="prop-value">{jobDetail?.job?.assignee_username || '—'}</span>
              </div>
              <div className="prop-field">
                <span className="prop-label">Workflow State</span>
                <span className="prop-value">{jobDetail?.job?.state || 'Annotation'}</span>
              </div>
              <div className="prop-field">
                <span className="prop-label">Action Status</span>
                <span className="prop-value">{jobDetail?.job?.action || 'New'}</span>
              </div>

              <div className="prop-field box-list-field">
                <span className="prop-label">
                  Boxes ảnh hiện tại ({currentImage ? (currentImage.bboxes || []).length : 0})
                </span>
                <div className="box-list" ref={boxListRef}>
                  {!currentImage && (
                    <span className="prop-value" style={{ opacity: 0.6 }}>Chưa chọn ảnh</span>
                  )}
                  {currentImage && (currentImage.bboxes || []).length === 0 && (
                    <span className="prop-value" style={{ opacity: 0.6 }}>Chưa có box</span>
                  )}
                  {(currentImage?.bboxes || []).map((box, idx) => {
                    const color = classColor(box.class);
                    const isSelected = selectedBoxId === box.id;
                    const label = box.class || DEFAULT_BOX_CLASS;
                    const hint = box.caption || box.ocr;
                    return (
                      <button
                        key={box.id}
                        type="button"
                        data-box-id={box.id}
                        className={`box-list-item${isSelected ? ' active' : ''}`}
                        title={hint || label}
                        onClick={() => setSelectedBoxId(box.id)}
                      >
                        <span
                          className="box-list-dot"
                          style={{ background: color || 'var(--text-muted)' }}
                        />
                        <span className="box-list-main">
                          <span className="box-list-title">{label}</span>
                          <span className="box-list-meta">#{idx + 1}</span>
                        </span>
                        {hint && <span className="box-list-hint">{hint}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="prop-field">
                <span className="prop-label">Classes trong Task ({taskLabels.length})</span>
                <div className="class-chip-list">
                  {taskLabels.length === 0 && (
                    <span className="prop-value" style={{ opacity: 0.6 }}>Chưa có class nào</span>
                  )}
                  {taskLabels.map((l) => (
                    <span
                      key={l.name}
                      className="class-chip"
                      style={{ '--chip-color': classColor(l.name) }}
                    >
                      {l.name}
                    </span>
                  ))}
                </div>
              </div>

              <div className="prop-actions" style={{ marginTop: '1rem' }}>
                <button className="topbar-btn primary" onClick={advanceJob} disabled={!canEdit} title={canEdit ? '' : 'Chế độ chỉ xem'}>
                  Completed (Advance)
                </button>
                <button className="topbar-btn danger" onClick={rejectJob} disabled={!canEdit} title={canEdit ? '' : 'Chế độ chỉ xem'}>
                  Reject
                </button>
                {user?.role === 'admin' && (
                  <>
                    <hr style={{ border: '0', height: '1px', background: 'var(--border)', margin: '.5rem 0' }} />
                    <label className="export-toggle">
                      <input type="checkbox" checked={exportIncludeImages} onChange={(e) => setExportIncludeImages(e.target.checked)} />
                      Kèm ảnh
                    </label>
                    <button className="topbar-btn" onClick={() => window.open(exportUrl('jobs', selectedJobId))}>
                      Export Job ZIP
                    </button>
                    {selectedTaskId && (
                      <button className="topbar-btn" onClick={() => window.open(exportUrl('tasks', selectedTaskId))}>
                        Export Task ZIP
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </aside>
        </div>

        {/* Footer Caption & Box Editor */}
        <footer className="caption-bar">
          <div className="tool-panel">
            <button
              type="button"
              className={`tool-btn ${activeTool === 'bbox' ? 'active' : ''}`}
              title={canEdit ? 'Bbox (B)' : 'Chế độ chỉ xem'}
              disabled={!canEdit}
              onClick={() => { setActiveTool('bbox'); setSegmentDraft([]); }}
            >
              <ToolIconBbox /><span>Bbox</span>
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'segment' ? 'active' : ''}`}
              title={canEdit ? 'Segment (S), Enter để đóng' : 'Chế độ chỉ xem'}
              disabled={!canEdit}
              onClick={() => { setActiveTool('segment'); setSegmentDraft([]); }}
            >
              <ToolIconSegment /><span>Segment</span>
            </button>
            <button
              type="button"
              className={`tool-btn ${activeTool === 'pan' ? 'active' : ''}`}
              title="Pan (H) — Ctrl+drag để di chuyển ảnh"
              onClick={() => { setActiveTool('pan'); setSegmentDraft([]); }}
            >
              <ToolIconPan /><span>Pan</span>
            </button>
            <button
              type="button"
              className="tool-btn"
              title={canEdit ? 'Image Caption (N)' : 'Chế độ chỉ xem'}
              disabled={!canEdit}
              onClick={handleCaption}
            >
              <ToolIconCaption /><span>Caption</span>
            </button>
            <div className="tool-zoom">
              <span>{Math.round(zoom * 100)}%</span>
            </div>
          </div>
          <div className="caption-bar-fields">
          <div className="caption-group">
            <span className="caption-label">Image Caption (N)</span>
            <textarea
              ref={captionRef}
              value={captionDraft}
              onChange={(e) => updateCaption(e.target.value)}
              onBlur={flushPendingSave}
              placeholder="Type image description..."
              disabled={!currentImage || !canEdit}
            />
          </div>
          <div className="caption-group">
            <span className="caption-label">Bbox Caption (R)</span>
            <textarea
              ref={boxCaptionRef}
              value={boxCaptionDraft}
              onChange={(e) => updateSelectedBoxCaption(e.target.value)}
              onBlur={flushPendingSave}
              placeholder={selectedBoxId ? 'Caption của vật thể...' : 'Chọn hoặc vẽ 1 Bbox'}
              disabled={!selectedBoxId || !canEdit}
            />
          </div>
          <div className="caption-group">
            <span className="caption-label">Bbox OCR (O)</span>
            <textarea
              ref={boxOcrRef}
              value={boxOcrDraft}
              onChange={(e) => updateSelectedBoxOcr(e.target.value)}
              onBlur={flushPendingSave}
              placeholder={selectedBoxId ? 'Text nhận dạng...' : 'Chọn hoặc vẽ 1 Bbox'}
              disabled={!selectedBoxId || !canEdit}
            />
          </div>
          <div className="caption-group">
            <span className="caption-label">Bbox Class (C)</span>
            <input
              ref={boxClassRef}
              list="task-labels"
              value={boxClassDraft}
              onChange={(e) => setBoxClassDraft(e.target.value)}
              onBlur={(e) => commitSelectedBoxClass(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitSelectedBoxClass(e.currentTarget.value);
                  e.currentTarget.blur();
                }
              }}
              placeholder={selectedBoxId ? 'Nhãn (class)...' : 'Chọn hoặc vẽ 1 Bbox'}
              disabled={!selectedBoxId || !canEdit}
            />
            <datalist id="task-labels">
              {taskLabels.map((l) => (
                <option key={l.name} value={l.name} />
              ))}
            </datalist>
          </div>
          <div className="caption-actions">
            {activeTool === 'segment' && segmentDraft.length > 0 && (
              <button className="topbar-btn primary" onClick={finishSegment}>
                Đóng Segment (Enter)
              </button>
            )}
            <button className="topbar-btn danger" onClick={deleteSelected} disabled={!currentImage}>
              Delete (X)
            </button>
          </div>
          </div>
        </footer>
      </main>

      {/* Bbox right-click context menu (mục 12 offer.md) */}
      {contextMenu && (
        <div
          className="context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button onClick={() => { setContextMenu(null); focusBoxField('ocr'); }}>OCR <span>O</span></button>
          <button onClick={() => { setContextMenu(null); focusBoxField('caption'); }}>Caption <span>R</span></button>
          <button onClick={() => { setContextMenu(null); focusBoxField('class'); }}>Class <span>C</span></button>
        </div>
      )}

      {/* Admin Panel Modal Overlay */}
      {showAdminModal && (
        <div className="admin-overlay" onClick={() => setShowAdminModal(false)}>
          <div className="admin-modal" onClick={(e) => e.stopPropagation()}>
            <div className="admin-modal-header">
              <h2>Admin Management operations</h2>
              <button className="admin-close" onClick={() => setShowAdminModal(false)}>×</button>
            </div>
            <div className="admin-body">
              <form onSubmit={handleCreateUser} className="admin-card">
                <h4>Tạo User</h4>
                <input value={newUser.username} onChange={(e) => setNewUser({ ...newUser, username: e.target.value })} placeholder="Username" required />
                <input type="password" value={newUser.password} onChange={(e) => setNewUser({ ...newUser, password: e.target.value })} placeholder="Password" required />
                <select value={newUser.role} onChange={(e) => setNewUser({ ...newUser, role: e.target.value })}>
                  <option value="annotator">Annotator</option>
                  <option value="reviewer">Reviewer</option>
                  <option value="admin">Admin</option>
                </select>
                <input value={newUser.supervisor_username} onChange={(e) => setNewUser({ ...newUser, supervisor_username: e.target.value })} placeholder="Supervisor username" />
                <button type="submit">Tạo User</button>
              </form>

              <div className="admin-users-title">System Users</div>
              <div className="user-list">
                {users.map((u) => (
                  <span key={u.username} className="user-chip">
                    {u.username} ({roleLabel(u.role)})
                  </span>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Pop-up message/toast notifications */}
      {message && <div className="toast">{message}</div>}
    </div>
  );
}

export default App;
