import { useEffect, useMemo, useRef, useState } from 'react';

const API_BASE = '';
const SESSION_KEEPALIVE_MS = 15 * 60 * 1000;
const DRAFT_STORAGE_PREFIX = 'annotation-draft:';

const filenameFromPath = (path) => (path ? path.split('/').pop() : '');

const parseErrorDetail = (data) => {
  if (!data?.detail) return 'Request failed';
  if (typeof data.detail === 'string') return data.detail;
  if (Array.isArray(data.detail)) return data.detail.map((d) => d.msg || String(d)).join(', ');
  return 'Request failed';
};

const applyTokenToUrl = (url, authToken) => {
  if (!authToken || !url.includes('token=')) return url;
  return url.replace(/([?&])token=[^&]*/, `$1token=${encodeURIComponent(authToken)}`);
};

const draftStorageKey = (jobId) => `${DRAFT_STORAGE_PREFIX}${jobId}`;

const footprintStorageKey = (username, jobId) => `annotation-footprint:${username}:${jobId}`;

const loadJobFootprint = (username, jobId) => {
  if (!username || !jobId) return null;
  try {
    const raw = localStorage.getItem(footprintStorageKey(username, jobId));
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (typeof data?.imageIndex === 'number') return data;
  } catch (e) {
    console.error('Footprint load failed:', e);
  }
  return null;
};

const saveJobFootprint = (username, jobId, imageIndex) => {
  if (!username || !jobId) return;
  try {
    localStorage.setItem(
      footprintStorageKey(username, jobId),
      JSON.stringify({ imageIndex, savedAt: Date.now() }),
    );
  } catch (e) {
    console.error('Footprint save failed:', e);
  }
};

const annosSignature = (annos) => JSON.stringify(annos || []);

// Class mặc định gán sẵn cho mọi Bbox/Segment mới tạo — người dùng có thể sửa lại sau.
const DEFAULT_BOX_CLASS = 'Object';
// Point segment nhỏ hơn handle bbox 0.25 (10px → 7.5px trên màn hình).
const SEGMENT_POINT_PX = 7.5;
const BOX_BORDER_PX = 1.75;
const BOX_BORDER_SELECTED_PX = 2.625;
const BOX_CORNER_PX = 10;

const ToolIconBbox = () => (
  <svg className="tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <rect x="4" y="6" width="16" height="12" rx="1" />
  </svg>
);
const ToolIconBoxTrack = () => (
  <svg className="tool-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <rect x="3" y="8" width="9" height="8" rx="1" />
    <rect x="12" y="8" width="9" height="8" rx="1" strokeDasharray="3 2" />
    <path d="M10.5 12h3" strokeLinecap="round" />
    <path d="M12.8 11.2l1.2 0.8-1.2 0.8" strokeLinecap="round" strokeLinejoin="round" />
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
const ToolIconLogout = () => (
  <svg className="tool-icon sidebar-footer-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9" />
  </svg>
);
const ToolIconAdmin = () => (
  <svg className="tool-icon sidebar-footer-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <circle cx="12" cy="12" r="3" />
    <path d="M12 1v2M12 21v2M4.22 4.22l1.42 1.42M18.36 18.36l1.42 1.42M1 12h2M21 12h2M4.22 19.78l1.42-1.42M18.36 5.64l1.42-1.42" />
  </svg>
);
const ToolIconTrash = () => (
  <svg className="tool-icon admin-trash-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    <path d="M3 6h18" />
    <path d="M8 6V4h8v2" />
    <path d="M19 6l-1 14H6L5 6" />
    <path d="M10 11v6M14 11v6" />
  </svg>
);
const ToolIconEye = ({ off = false }) => (
  <svg className="box-list-eye-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true">
    {off ? (
      <>
        <path d="M3 3l18 18" />
        <path d="M10.58 10.58a2 2 0 0 0 2.84 2.84" />
        <path d="M9.88 5.09A10.94 10.94 0 0 1 12 5c7 0 10 7 10 7a18.45 18.45 0 0 1-2.16 3.19" />
        <path d="M6.61 6.61A18.48 18.48 0 0 0 2 12s3 7 10 7a10.94 10.94 0 0 0 2.12-.26" />
      </>
    ) : (
      <>
        <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7z" />
        <circle cx="12" cy="12" r="3" />
      </>
    )}
  </svg>
);

const BOX_CORNERS = ['nw', 'ne', 'sw', 'se'];
const EMPTY_USER_FORM = { username: '', password: '', role: 'annotator', supervisor_username: '' };
const DEFAULT_EXPORT_OPTIONS = { includeImages: true, boxFilter: 'all' };
const EMPTY_JOB_FILTERS = {
  job_id: { enabled: false, query: '' },
  assignee: { enabled: false, query: '' },
  state: { enabled: false, query: '' },
  action: { enabled: false, query: '' },
};
const JOB_FILTER_FIELDS = [
  { key: 'job_id', label: 'Job ID' },
  { key: 'assignee', label: 'Assignee' },
  { key: 'state', label: 'State' },
  { key: 'action', label: 'Action' },
];
const ROLE_RANK = { annotator: 1, reviewer: 2, admin: 3 };

const filterEligibleSupervisors = (users, role, subjectUsername) =>
  users.filter(
    (u) =>
      u.username !== subjectUsername &&
      (ROLE_RANK[u.role] || 0) >= (ROLE_RANK[role] || 1)
  );

// Bảng màu cố định cho từng class (mỗi class 1 màu riêng, khác nhau rõ ràng).
// Khi bấm chọn box KHÔNG đổi màu nữa — box giữ đúng màu theo class của nó.
const CLASS_COLORS = [
  '#38bdf8', '#f472b6', '#facc15', '#34d399', '#a78bfa', '#fb923c',
  '#22d3ee', '#f87171', '#4ade80', '#c084fc', '#fbbf24', '#60a5fa',
  '#e879f9', '#2dd4bf', '#fca5a5', '#a3e635',
];

// Kích thước bbox tối thiểu theo pixel màn hình — zoom to thì min norm nhỏ hơn (vẽ box mảnh được).
const MIN_BOX_SCREEN_PX = 4;
const minBoxNorm = (rect) => {
  const w = Math.max(rect?.width || 1, 1);
  return Math.min(0.01, MIN_BOX_SCREEN_PX / w);
};

const cloneBoxSnapshot = (box) => ({
  ...box,
  segment: box.segment?.length ? box.segment.map(([x, y]) => [x, y]) : [],
});

const boxExistsOnLaterFrame = (annos, boxId, frameIndex) => {
  if (frameIndex + 1 >= annos.length) return false;
  return (annos[frameIndex + 1]?.bboxes || []).some((b) => b.id === boxId);
};

const addBoxTrackFromFrame = (annos, templateBox, startFrameIndex) =>
  annos.map((item, idx) => {
    if (idx < startFrameIndex) return item;
    if ((item.bboxes || []).some((b) => b.id === templateBox.id)) return item;
    return {
      ...item,
      bboxes: [...(item.bboxes || []), cloneBoxSnapshot(templateBox)],
    };
  });

const removeBoxFromFrameOnward = (annos, boxId, frameIndex) =>
  annos.map((item, idx) => {
    if (idx < frameIndex) return item;
    return {
      ...item,
      bboxes: (item.bboxes || []).filter((b) => b.id !== boxId),
    };
  });

const filterClassNames = (names, query) => {
  const q = (query || '').trim().toLowerCase();
  if (!q) return names;
  return names.filter((name) => name.toLowerCase().includes(q));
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

  // Annotation tools: 'bbox' | 'box-track' | 'segment' | 'pan'
  const [activeTool, setActiveTool] = useState('pan');
  const [drawBoxClass, setDrawBoxClass] = useState(DEFAULT_BOX_CLASS);
  const [showBboxClassPicker, setShowBboxClassPicker] = useState(false);
  const [showSegmentClassPicker, setShowSegmentClassPicker] = useState(false);
  const [recentDrawClasses, setRecentDrawClasses] = useState([]);
  const [newDrawClassDraft, setNewDrawClassDraft] = useState('');
  const [showBoxClassPicker, setShowBoxClassPicker] = useState(false);
  const [boxClassFilterDraft, setBoxClassFilterDraft] = useState('');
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
  const [userForm, setUserForm] = useState(EMPTY_USER_FORM);
  const [editingUsername, setEditingUsername] = useState(null);
  const [selectedExportJobIds, setSelectedExportJobIds] = useState(() => new Set());
  const [jobFilters, setJobFilters] = useState(EMPTY_JOB_FILTERS);
  const [showJobFilterPanel, setShowJobFilterPanel] = useState(false);
  const [jobFilterFocusKey, setJobFilterFocusKey] = useState(null);
  const [exportModal, setExportModal] = useState(null);
  const [exportOptions, setExportOptions] = useState(DEFAULT_EXPORT_OPTIONS);
  const [imageReady, setImageReady] = useState(false);

  // Drag, resize, and draw states
  const [dragState, setDragState] = useState(null);
  const [drawState, setDrawState] = useState(null);
  const [tempBox, setTempBox] = useState(null);

  const canvasRef = useRef(null);
  const imageContainerRef = useRef(null);
  const imageRef = useRef(null);
  const boxListRef = useRef(null);
  const imageListRef = useRef(null);
  const captionRef = useRef(null);
  const boxCaptionRef = useRef(null);
  const boxOcrRef = useRef(null);
  const boxClassPickerInputRef = useRef(null);
  const drawClassPickerInputRef = useRef(null);
  const initialAnnosRef = useRef(null);
  const lastSavedAnnosRef = useRef('');
  const lastMousePosRef = useRef({ x: 0.5, y: 0.5 });
  const pendingSaveRef = useRef(null); // { timer, data } — debounce lưu text field để tránh race giữa các request
  const adminFormRef = useRef(null);
  const tokenRef = useRef(token);
  const refreshInFlightRef = useRef(null);
  // taskId → Map(className → color) — màu cố định trong phạm vi 1 task (mọi job cùng task)
  const taskClassColorMapsRef = useRef(new Map());
  const [adminListHeight, setAdminListHeight] = useState(null);

  useEffect(() => {
    tokenRef.current = token;
  }, [token]);

  const persistDraft = (jobId, draftAnnotations) => {
    if (!jobId || !draftAnnotations?.length) return;
    try {
      localStorage.setItem(
        draftStorageKey(jobId),
        JSON.stringify({ annotations: draftAnnotations, savedAt: Date.now() })
      );
    } catch (e) {
      console.error('Draft backup failed:', e);
    }
  };

  const clearDraft = (jobId) => {
    if (!jobId) return;
    localStorage.removeItem(draftStorageKey(jobId));
  };

  const showToast = (msg) => {
    setMessage(msg);
    setTimeout(() => {
      setMessage((prev) => (prev === msg ? '' : prev));
    }, 4000);
  };

  const applySessionToken = (accessToken, sessionUser) => {
    localStorage.setItem('token', accessToken);
    tokenRef.current = accessToken;
    setToken(accessToken);
    if (sessionUser) setUser(sessionUser);
  };

  const invalidateSession = (reason) => {
    if (selectedJobId && annotations.length) {
      persistDraft(selectedJobId, annotations);
    }
    localStorage.removeItem('token');
    tokenRef.current = '';
    setToken('');
    setUser(null);
    showToast(reason || 'Phiên đăng nhập hết hạn. Bản nháp đã lưu tạm trên trình duyệt — đăng nhập lại để khôi phục.');
  };

  const refreshSession = async () => {
    const currentToken = tokenRef.current;
    if (!currentToken) throw new Error('Unauthorized');
    if (refreshInFlightRef.current) return refreshInFlightRef.current;

    refreshInFlightRef.current = (async () => {
      const res = await fetch(applyTokenToUrl(`${API_BASE}/auth/refresh?token=${currentToken}`, currentToken), {
        method: 'POST',
        headers: { Authorization: `Bearer ${currentToken}` },
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : {};
      if (!res.ok) throw new Error(parseErrorDetail(data));
      applySessionToken(data.access_token, data.user);
      return data.access_token;
    })();

    try {
      return await refreshInFlightRef.current;
    } finally {
      refreshInFlightRef.current = null;
    }
  };

  const fetchJson = async (url, options = {}, { retryAuth = true } = {}) => {
    const request = async (authToken) => {
      const requestUrl = applyTokenToUrl(url, authToken);
      const res = await fetch(requestUrl, {
        ...options,
        headers: {
          'Content-Type': 'application/json',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
          ...(options.headers || {}),
        },
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : {};
      return { res, data };
    };

    let authToken = tokenRef.current;
    let { res, data } = await request(authToken);

    if (res.status === 401 && retryAuth && authToken) {
      try {
        authToken = await refreshSession();
        ({ res, data } = await request(authToken));
      } catch (refreshErr) {
        invalidateSession('Phiên đăng nhập hết hạn. Bản nháp đã lưu tạm trên trình duyệt — đăng nhập lại để khôi phục.');
        throw refreshErr;
      }
    }

    if (!res.ok) throw new Error(parseErrorDetail(data));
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
      if (!tokenRef.current) return;
      showToast(err.message);
    }
  };

  useEffect(() => {
    refreshData();
  }, [token]);

  useEffect(() => {
    if (!token) return undefined;
    const keepAlive = () => {
      if (document.visibilityState === 'hidden') return;
      refreshSession().catch((err) => {
        console.error('Session keepalive failed:', err);
      });
    };
    keepAlive();
    const timer = setInterval(keepAlive, SESSION_KEEPALIVE_MS);
    return () => clearInterval(timer);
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
    const boxes = (currentImage?.bboxes || []).filter((b) => b.visible !== false);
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

  const getTaskColorMap = (taskId) => {
    if (!taskClassColorMapsRef.current.has(taskId)) {
      taskClassColorMapsRef.current.set(taskId, new Map());
    }
    return taskClassColorMapsRef.current.get(taskId);
  };

  const seedTaskClassColors = (taskId, names) => {
    if (!taskId) return;
    const map = getTaskColorMap(taskId);
    [...names]
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b))
      .forEach((name) => {
        if (!map.has(name)) {
          map.set(name, CLASS_COLORS[map.size % CLASS_COLORS.length]);
        }
      });
  };

  // Màu cố định theo task: gán lần đầu khi class xuất hiện, dùng chung mọi job trong task.
  const classColor = (name) => {
    const taskId = jobDetail?.task?.id;
    if (!name || !taskId) return null;
    const map = getTaskColorMap(taskId);
    if (!map.has(name)) {
      map.set(name, CLASS_COLORS[map.size % CLASS_COLORS.length]);
    }
    return map.get(name);
  };

  // Kích thước UI (viền box, point, handle) không đổi trên màn hình khi zoom ảnh.
  const uiScale = (px) => px / zoom;

  const resetCanvasView = () => {
    setZoom(1);
    setPanOffset({ x: 0, y: 0 });
  };

  useEffect(() => {
    if (!token || !selectedJobId) return;
    setDrawBoxClass(DEFAULT_BOX_CLASS);
    setRecentDrawClasses([]);
    setShowBboxClassPicker(false);
    setShowSegmentClassPicker(false);
    setShowBoxClassPicker(false);
    setNewDrawClassDraft('');
    setBoxClassFilterDraft('');
    const jobIdToOpen = selectedJobId;
    (async () => {
      // Luôn thử giành lock, nhưng KHÔNG chặn việc mở Job để xem nếu bị người
      // khác giữ — chỉ 404 (job không tồn tại)/403 (không có quyền) mới chặn
      // vào workspace. Nếu lock đang bị người khác giữ, backend trả về
      // acquired=false (không lỗi) và job.locked_by (đọc lại ở bước fetch job
      // detail ngay dưới) sẽ phản ánh đúng ai đang giữ — frontend dựa vào đó
      // để tự chuyển sang chế độ chỉ xem (canEdit ở dưới).
      try {
        await fetchJson(`${API_BASE}/api/jobs/${jobIdToOpen}/open?token=${tokenRef.current}`, { method: 'POST' });
      } catch (err) {
        console.error(err);
        if (!tokenRef.current) return;
        showToast(err.message);
        setSelectedJobId(null);
        setView((v) => (v === 'annotate' ? (user?.role === 'admin' ? 'task-detail' : 'dashboard') : v));
        return;
      }
      try {
        const detail = await fetchJson(`${API_BASE}/api/jobs/${jobIdToOpen}?token=${tokenRef.current}`);
        setJobDetail(detail);
        const serverAnnotations = detail.annotations || [];
        let loadedAnnotations = serverAnnotations;
        const serverSig = annosSignature(serverAnnotations);
        const draftRaw = localStorage.getItem(draftStorageKey(jobIdToOpen));
        if (draftRaw) {
          try {
            const draft = JSON.parse(draftRaw);
            if (draft.annotations?.length) {
              const draftSig = annosSignature(draft.annotations);
              if (draftSig === serverSig) {
                clearDraft(jobIdToOpen);
              } else {
                const restore = window.confirm('Có bản nháp chưa lưu từ phiên trước. Khôi phục bản nháp?');
                if (restore) {
                  loadedAnnotations = draft.annotations;
                  showToast('Đã khôi phục bản nháp — nhấn Ctrl+S để lưu lên server');
                } else {
                  clearDraft(jobIdToOpen);
                }
              }
            }
          } catch (e) {
            console.error('Draft restore failed:', e);
          }
        }
        lastSavedAnnosRef.current = serverSig;
        const classNames = new Set();
        loadedAnnotations.forEach((item) => {
          (item.bboxes || []).forEach((b) => {
            if (b.class) classNames.add(b.class);
          });
        });
        seedTaskClassColors(detail.task?.id, classNames);
        setAnnotations(loadedAnnotations);
        let startIndex = 0;
        const footprint = user?.username ? loadJobFootprint(user.username, jobIdToOpen) : null;
        if (
          footprint
          && footprint.imageIndex > 0
          && footprint.imageIndex < loadedAnnotations.length
        ) {
          const resumeName = filenameFromPath(loadedAnnotations[footprint.imageIndex]?.path) || `#${footprint.imageIndex + 1}`;
          const resume = window.confirm(
            `Tiếp tục từ ảnh ${footprint.imageIndex + 1}/${loadedAnnotations.length} (${resumeName})?\n\nOK = tiếp tục\nCancel = bắt đầu lại từ đầu`,
          );
          startIndex = resume ? footprint.imageIndex : 0;
        }
        setCurrentIndex(startIndex);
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
        if (!tokenRef.current) return;
        showToast(err.message);
      }
    })();
    // Chỉ reload job khi đổi job hoặc user chủ động refresh — KHÔNG phụ thuộc token
    // (session refresh 15 phút trước đây gây reload toàn màn hình + reset zoom/ảnh).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedJobId, jobLoadNonce]);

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
    fetchJson(`${API_BASE}/api/tasks/${jobDetail.task.id}/labels?token=${tokenRef.current}`)
      .then(setTaskLabels)
      .catch(() => setTaskLabels([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jobDetail?.task?.id, jobLoadNonce]);

  // Bổ sung màu cho label mới từ task (không ghi đè class đã có trong task).
  useEffect(() => {
    const taskId = jobDetail?.task?.id;
    if (!taskId || !taskLabels.length) return;
    seedTaskClassColors(
      taskId,
      taskLabels.map((label) => label.name),
    );
  }, [jobDetail?.task?.id, taskLabels]);

  useEffect(() => {
    if (!selectedJobId || !user?.username || annotations.length === 0) return;
    saveJobFootprint(user.username, selectedJobId, currentIndex);
  }, [currentIndex, selectedJobId, user?.username, annotations.length]);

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
    setBoxClassFilterDraft(selectedBox ? selectedBox.class || '' : '');
    setShowBoxClassPicker(false);
  }, [currentImage, selectedBoxId]);

  const saveAnnotations = async (nextAnnotations) => {
    if (!selectedJobId) return false;
    // Chốt chặn cuối cùng ở frontend (mọi đường lưu — commitChange, debounce
    // gõ text, undo/redo, Ctrl+S — đều đi qua đây): không có quyền lưu thì
    // báo rõ và không gọi API, dù có lỡ sót chỗ nào chưa disable UI phía trên.
    // Backend (save_annotations) vẫn tự chặn lại lần nữa nếu request lọt qua.
    if (!canEdit) {
      showToast(`Không thể lưu: job đang được ${jobLock?.locked_by} chỉnh sửa (bạn đang ở chế độ chỉ xem)`);
      return false;
    }
    try {
      await fetchJson(`${API_BASE}/api/jobs/${selectedJobId}/annotations?token=${tokenRef.current}`, {
        method: 'POST',
        body: JSON.stringify(nextAnnotations),
      });
      clearDraft(selectedJobId);
      lastSavedAnnosRef.current = annosSignature(nextAnnotations);
      setJobs((prev) => prev.map((j) => (
        j.id === selectedJobId ? { ...j, action: 'In Progress', last_update: new Date().toISOString() } : j
      )));
      setJobDetail((prev) => (
        prev?.job?.id === selectedJobId
          ? { ...prev, job: { ...prev.job, action: 'In Progress', last_update: new Date().toISOString() } }
          : prev
      ));
      return true;
    } catch (err) {
      if (tokenRef.current) {
        persistDraft(selectedJobId, nextAnnotations);
        showToast('Error saving: ' + err.message);
      }
      return false;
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

  useEffect(() => {
    if (!selectedJobId || !annotations.length || view !== 'annotate') return undefined;
    const timer = setTimeout(() => {
      const sig = annosSignature(annotations);
      if (sig === lastSavedAnnosRef.current) {
        clearDraft(selectedJobId);
        return;
      }
      persistDraft(selectedJobId, annotations);
    }, 2000);
    return () => clearTimeout(timer);
  }, [annotations, selectedJobId, view]);

  const handleLogin = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const username = form.get('username');
    const password = form.get('password');
    const params = new URLSearchParams({ username, password });
    try {
      const res = await fetch(`${API_BASE}/auth/login?${params.toString()}`);
      const data = await res.json();
      if (!res.ok) throw new Error(parseErrorDetail(data));
      applySessionToken(data.access_token, data.user);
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
    tokenRef.current = '';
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
    setDrawBoxClass(DEFAULT_BOX_CLASS);
    setShowBboxClassPicker(false);
    setShowBoxClassPicker(false);
    setNewDrawClassDraft('');
    setBoxClassFilterDraft('');
    setView(user?.role === 'admin' ? 'task-detail' : 'dashboard');
    await refreshData();
  };

  const handleUpdateAssignee = async (jobId, assigneeUsername) => {
    if (!assigneeUsername) return;
    try {
      const updated = await fetchJson(`${API_BASE}/api/jobs/${jobId}?token=${token}`, {
        method: 'PATCH',
        body: JSON.stringify({ assignee_username: assigneeUsername }),
      });
      setJobs((prev) => prev.map((j) => (j.id === jobId ? updated : j)));
      showToast(`Job #${jobId} assigned to ${assigneeUsername}`);
    } catch (err) {
      showToast(err.message);
    }
  };

  const openJob = (jobId, taskId) => {
    if (taskId) setSelectedTaskId(taskId);
    setDrawBoxClass(DEFAULT_BOX_CLASS);
    setShowBboxClassPicker(false);
    setShowBoxClassPicker(false);
    setNewDrawClassDraft('');
    setBoxClassFilterDraft('');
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

  const rolePillClass = (role) => {
    if (role === 'admin') return 'role-pill role-pill--admin';
    if (role === 'reviewer') return 'role-pill role-pill--reviewer';
    return 'role-pill role-pill--annotator';
  };

  const toggleBoxVisibility = (boxId) => {
    if (!currentImage || !canEdit) return;
    const next = annotations.map((item) => {
      if (item.id !== currentImage.id) return item;
      return {
        ...item,
        bboxes: (item.bboxes || []).map((box) =>
          box.id === boxId ? { ...box, visible: box.visible === false } : box
        ),
      };
    });
    commitChange(next, 'Box visibility toggled');
  };

  const allBoxesVisible = useMemo(() => {
    const boxes = currentImage?.bboxes || [];
    return boxes.length > 0 && boxes.every((b) => b.visible !== false);
  }, [currentImage?.bboxes]);

  const toggleAllBoxesVisibility = () => {
    if (!currentImage || !canEdit) return;
    const boxes = currentImage.bboxes || [];
    if (boxes.length === 0) return;
    const showAll = !allBoxesVisible;
    const next = annotations.map((item) => {
      if (item.id !== currentImage.id) return item;
      return {
        ...item,
        bboxes: boxes.map((box) => ({ ...box, visible: showAll })),
      };
    });
    commitChange(next, showAll ? 'All boxes shown' : 'All boxes hidden');
  };

  const buildExportUrl = (scope, options, jobId = null) => {
    const params = new URLSearchParams({
      token,
      include_images: options.includeImages ? 'true' : 'false',
    });
    if (options.boxFilter === 'visible') params.set('visible_only', 'true');
    if (options.boxFilter === 'invisible') params.set('invisible_only', 'true');

    if (scope === 'task') {
      return `${API_BASE}/api/tasks/${selectedTaskId}/export?${params.toString()}`;
    }
    if (scope === 'jobs') {
      params.set('job_ids', [...selectedExportJobIds].join(','));
      return `${API_BASE}/api/tasks/${selectedTaskId}/export-jobs?${params.toString()}`;
    }
    return `${API_BASE}/api/jobs/${jobId}/export?${params.toString()}`;
  };

  const openExportModal = (scope, jobId = null) => {
    setExportOptions(DEFAULT_EXPORT_OPTIONS);
    setExportModal({ scope, jobId });
  };

  const closeExportModal = () => setExportModal(null);

  const confirmExport = () => {
    if (!exportModal) return;
    const { scope, jobId } = exportModal;
    if (scope === 'jobs' && selectedExportJobIds.size === 0) return;
    window.open(buildExportUrl(scope, exportOptions, jobId));
    closeExportModal();
  };

  const toggleExportJobPick = (jobId) => {
    setSelectedExportJobIds((prev) => {
      const next = new Set(prev);
      if (next.has(jobId)) next.delete(jobId);
      else next.add(jobId);
      return next;
    });
  };

  const selectedTaskJobs = useMemo(
    () => (selectedTaskId
      ? jobs.filter((j) => j.task_id === selectedTaskId).sort((a, b) => a.id - b.id)
      : []),
    [jobs, selectedTaskId]
  );

  const jobFilterOptions = useMemo(() => ({
    job_id: [...new Set(selectedTaskJobs.map((j) => String(j.id)))].sort((a, b) => Number(a) - Number(b)),
    state: [...new Set(selectedTaskJobs.map((j) => j.state))].sort(),
    action: [...new Set(selectedTaskJobs.map((j) => j.action))].sort(),
    assignee: [...new Set(selectedTaskJobs.map((j) => j.assignee_username || '—'))].sort(),
  }), [selectedTaskJobs]);

  const jobMatchesFilterField = (job, field, query) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    if (field === 'job_id') return String(job.id).includes(q);
    if (field === 'assignee') {
      const val = job.assignee_username || '';
      const display = val || '—';
      return val.toLowerCase().includes(q) || display.toLowerCase().includes(q);
    }
    if (field === 'state') return job.state.toLowerCase().includes(q);
    if (field === 'action') return job.action.toLowerCase().includes(q);
    return true;
  };

  const filteredTaskJobs = useMemo(() => selectedTaskJobs.filter((job) => (
    JOB_FILTER_FIELDS.every(({ key }) => {
      const filter = jobFilters[key];
      if (!filter.enabled || !filter.query.trim()) return true;
      return jobMatchesFilterField(job, key, filter.query);
    })
  )), [selectedTaskJobs, jobFilters]);

  const getJobFilterSuggestions = (key, query) => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const pool = jobFilterOptions[key] || [];
    return pool.filter((value) => value.toLowerCase().includes(q)).slice(0, 8);
  };

  const toggleJobFilterKey = (key) => {
    setJobFilters((prev) => {
      const nextEnabled = !prev[key].enabled;
      return {
        ...prev,
        [key]: { enabled: nextEnabled, query: nextEnabled ? prev[key].query : '' },
      };
    });
  };

  const setJobFilterQuery = (key, query) => {
    setJobFilters((prev) => ({ ...prev, [key]: { ...prev[key], query } }));
  };

  const applyJobFilterSuggestion = (key, value) => {
    setJobFilters((prev) => ({ ...prev, [key]: { enabled: true, query: value } }));
    setJobFilterFocusKey(null);
  };

  const clearJobFilters = () => {
    setJobFilters(EMPTY_JOB_FILTERS);
  };

  const hasActiveJobFilters = JOB_FILTER_FIELDS.some(
    ({ key }) => jobFilters[key].enabled && jobFilters[key].query.trim()
  );

  const allExportJobsSelected = useMemo(
    () => filteredTaskJobs.length > 0 && filteredTaskJobs.every((j) => selectedExportJobIds.has(j.id)),
    [filteredTaskJobs, selectedExportJobIds]
  );

  const toggleExportAllJobs = () => {
    const targetIds = filteredTaskJobs.map((j) => j.id);
    const allSelected = targetIds.length > 0 && targetIds.every((id) => selectedExportJobIds.has(id));
    setSelectedExportJobIds((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        targetIds.forEach((id) => next.delete(id));
      } else {
        targetIds.forEach((id) => next.add(id));
      }
      return next;
    });
  };

  useEffect(() => {
    setSelectedExportJobIds(new Set());
    setJobFilters(EMPTY_JOB_FILTERS);
    setShowJobFilterPanel(false);
    setJobFilterFocusKey(null);
  }, [selectedTaskId]);

  useEffect(() => {
    if (!showAdminModal) {
      setAdminListHeight(null);
      return undefined;
    }
    const node = adminFormRef.current;
    if (!node) return undefined;
    const syncHeight = () => setAdminListHeight(node.offsetHeight);
    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    observer.observe(node);
    return () => observer.disconnect();
  }, [showAdminModal, editingUsername, userForm.role, users.length]);

  const eligibleSupervisors = useMemo(
    () => filterEligibleSupervisors(users, userForm.role, editingUsername || userForm.username),
    [users, userForm.role, editingUsername, userForm.username]
  );

  const handleUserFormRoleChange = (role) => {
    setUserForm((prev) => {
      const subject = editingUsername || prev.username;
      const eligible = filterEligibleSupervisors(users, role, subject);
      const supOk =
        prev.supervisor_username &&
        eligible.some((u) => u.username === prev.supervisor_username);
      return { ...prev, role, supervisor_username: supOk ? prev.supervisor_username : '' };
    });
  };

  const resetUserForm = () => {
    setUserForm(EMPTY_USER_FORM);
    setEditingUsername(null);
  };

  const closeAdminModal = () => {
    setShowAdminModal(false);
    resetUserForm();
  };

  const selectUserForEdit = (u) => {
    const eligible = filterEligibleSupervisors(users, u.role, u.username);
    const supervisor =
      u.supervisor_username && eligible.some((x) => x.username === u.supervisor_username)
        ? u.supervisor_username
        : '';
    setEditingUsername(u.username);
    setUserForm({
      username: u.username,
      password: '',
      role: u.role,
      supervisor_username: supervisor,
    });
  };

  const handleSaveUser = async (event) => {
    event.preventDefault();
    try {
      if (editingUsername) {
        const body = {
          role: userForm.role,
          supervisor_username: userForm.supervisor_username || null,
        };
        if (userForm.password) body.password = userForm.password;
        await fetchJson(
          `${API_BASE}/api/users/${encodeURIComponent(editingUsername)}?token=${token}`,
          { method: 'PATCH', body: JSON.stringify(body) }
        );
        showToast(`Đã cập nhật user ${editingUsername}`);
      } else {
        await fetchJson(`${API_BASE}/api/users?token=${token}`, {
          method: 'POST',
          body: JSON.stringify(userForm),
        });
        showToast(`Đã tạo user ${userForm.username}`);
      }
      resetUserForm();
      await refreshData();
    } catch (err) {
      showToast(err.message);
    }
  };

  const handleDeleteUser = async (username, event) => {
    event?.stopPropagation();
    if (!window.confirm(`Xóa user "${username}"?`)) return;
    try {
      await fetchJson(`${API_BASE}/api/users/${encodeURIComponent(username)}?token=${token}`, {
        method: 'DELETE',
      });
      if (editingUsername === username) resetUserForm();
      await refreshData();
      showToast(`Đã xóa user ${username}`);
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
    if (field === 'class') {
      openBoxClassPicker();
      return;
    }
    const refs = { ocr: boxOcrRef, caption: boxCaptionRef };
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
      const frameIndex = currentIndex;
      const next = boxExistsOnLaterFrame(annotations, selectedBoxId, frameIndex)
        ? removeBoxFromFrameOnward(annotations, selectedBoxId, frameIndex)
        : annotations.map((item) => {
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
    if (!canonical) return;
    if (canonical === rawValue) {
      setAnnotations((prev) => prev.map((item) => ({
        ...item,
        bboxes: (item.bboxes || []).map((b) => (b.id === boxId ? { ...b, class: canonical } : b)),
      })));
      return;
    }
    const next = annotations.map((item) => ({
      ...item,
      bboxes: (item.bboxes || []).map((b) => (b.id === boxId ? { ...b, class: canonical } : b)),
    }));
    setAnnotations(next);
    saveAnnotations(next);
  };

  const drawClassOptions = useMemo(() => {
    const names = new Set([DEFAULT_BOX_CLASS, drawBoxClass, ...taskLabels.map((l) => l.name)]);
    return [...names].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }, [taskLabels, drawBoxClass]);

  const orderedTaskLabels = useMemo(() => {
    const byName = new Map(taskLabels.map((l) => [l.name, l]));
    const ordered = [];
    recentDrawClasses.forEach((name) => {
      if (byName.has(name)) {
        ordered.push(byName.get(name));
        byName.delete(name);
      }
    });
    [...byName.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((label) => ordered.push(label));
    return ordered;
  }, [taskLabels, recentDrawClasses]);

  const bumpRecentDrawClass = (name) => {
    if (!name) return;
    setRecentDrawClasses((prev) => [name, ...prev.filter((n) => n !== name)]);
  };

  const copyImageFilename = async () => {
    if (!currentImage) return;
    const name = filenameFromPath(currentImage.path);
    try {
      await navigator.clipboard.writeText(name);
      showToast(`Đã copy: ${name}`);
    } catch (err) {
      showToast('Không copy được tên file');
      console.error(err);
    }
  };

  const goToImage = (index) => {
    if (index < 0 || index >= annotations.length) return;
    flushPendingSave();
    setCurrentIndex(index);
    setSelectedBoxId(null);
    setSegmentDraft([]);
  };

  const filteredDrawClassOptions = useMemo(
    () => filterClassNames(drawClassOptions, newDrawClassDraft),
    [drawClassOptions, newDrawClassDraft],
  );

  const boxClassOptions = useMemo(() => {
    const names = new Set([DEFAULT_BOX_CLASS, boxClassDraft, ...taskLabels.map((l) => l.name)]);
    const selected = currentImage?.bboxes?.find((b) => b.id === selectedBoxId);
    if (selected?.class) names.add(selected.class);
    return [...names].filter(Boolean).sort((a, b) => a.localeCompare(b));
  }, [taskLabels, boxClassDraft, currentImage, selectedBoxId]);

  const filteredBoxClassOptions = useMemo(
    () => filterClassNames(boxClassOptions, boxClassFilterDraft),
    [boxClassOptions, boxClassFilterDraft],
  );

  const taskLabelNameSet = useMemo(
    () => new Set(taskLabels.map((l) => l.name)),
    [taskLabels],
  );

  const formatLabelUsageAlert = (labelName, usages) => {
    const lines = usages.map(
      (u) => `• Task #${u.task_id} (${u.task_name}): Job ${u.job_id} — ${u.filename}`,
    );
    const extra = usages.length > 30 ? `\n\n… và ${usages.length - 30} ảnh khác` : '';
    const shown = lines.slice(0, 30).join('\n');
    return `Không thể xóa nhãn "${labelName}" vì đang được dùng:\n\n${shown}${extra}`;
  };

  const deleteTaskLabel = async (labelName) => {
    const taskId = jobDetail?.task?.id;
    if (!taskId || !labelName || !taskLabelNameSet.has(labelName)) return;

    const normalized = labelName.toLowerCase();
    const localUsages = [];
    annotations.forEach((item) => {
      const filename = filenameFromPath(item.path || item.filename) || '?';
      const hasLabel = (item.bboxes || []).some(
        (b) => (b.class || '').trim().toLowerCase() === normalized,
      );
      if (hasLabel) {
        localUsages.push({
          filename,
          job_id: selectedJobId,
          task_id: taskId,
          task_name: jobDetail?.task?.name || `Task #${taskId}`,
        });
      }
    });
    if (localUsages.length) {
      window.alert(formatLabelUsageAlert(labelName, localUsages));
      return;
    }

    if (!window.confirm(`Xóa nhãn "${labelName}" khỏi task?`)) return;

    try {
      const requestUrl = applyTokenToUrl(
        `${API_BASE}/api/tasks/${taskId}/labels?name=${encodeURIComponent(labelName)}&token=${tokenRef.current}`,
        tokenRef.current,
      );
      const res = await fetch(requestUrl, {
        method: 'DELETE',
        headers: tokenRef.current ? { Authorization: `Bearer ${tokenRef.current}` } : {},
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : {};

      if (res.status === 409 && data.detail?.usages?.length) {
        window.alert(formatLabelUsageAlert(labelName, data.detail.usages));
        return;
      }
      if (!res.ok) throw new Error(parseErrorDetail(data));

      setTaskLabels((prev) => prev.filter((l) => l.name !== labelName));
      if (drawBoxClass === labelName) {
        setDrawBoxClass(DEFAULT_BOX_CLASS);
        setRecentDrawClasses((prev) => prev.filter((n) => n !== labelName));
      }
      if (boxClassDraft === labelName) {
        setBoxClassDraft(DEFAULT_BOX_CLASS);
        setBoxClassFilterDraft(DEFAULT_BOX_CLASS);
      }
      showToast(`Đã xóa nhãn ${labelName}`);
    } catch (err) {
      showToast('Không xóa được nhãn: ' + err.message);
    }
  };

  const closeBoxClassPicker = (revert = true) => {
    setShowBoxClassPicker(false);
    if (revert) setBoxClassFilterDraft(boxClassDraft || '');
  };

  const renderBoxClassSuggestions = () => {
    if (!showBoxClassPicker) return null;
    return (
      <div
        className="bbox-class-popover bbox-class-popover--footer bbox-class-popover--suggest-only"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="bbox-class-list">
          {filteredBoxClassOptions.length === 0 && boxClassFilterDraft.trim() && (
            <span className="bbox-class-empty">Không có class khớp — Enter để tạo mới</span>
          )}
          {filteredBoxClassOptions.map((name) => (
            <button
              key={name}
              type="button"
              className={`bbox-class-option${boxClassDraft === name ? ' active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => selectBoxClass(name)}
            >
              <span
                className="bbox-class-dot"
                style={{ background: classColor(name) || 'var(--text-muted)' }}
              />
              <span className="bbox-class-name">{name}</span>
            </button>
          ))}
        </div>
      </div>
    );
  };

  const renderClassPickerPopover = ({
    title,
    options,
    activeName,
    draft,
    onDraftChange,
    onSelect,
    onCreate,
    inputRef,
    popoverClassName = '',
    createPlaceholder = 'Tìm hoặc tạo class...',
  }) => (
    <div
      className={`bbox-class-popover ${popoverClassName}`.trim()}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="bbox-class-popover-title">{title}</div>
      <div className="bbox-class-list">
        {options.length === 0 && draft.trim() && (
          <span className="bbox-class-empty">Không có class khớp</span>
        )}
        {options.map((name) => (
          <button
            key={name}
            type="button"
            className={`bbox-class-option${activeName === name ? ' active' : ''}`}
            onClick={() => onSelect(name)}
          >
            <span
              className="bbox-class-dot"
              style={{ background: classColor(name) || 'var(--text-muted)' }}
            />
            <span className="bbox-class-name">{name}</span>
          </button>
        ))}
      </div>
      <div className="bbox-class-create">
        <input
          ref={inputRef}
          value={draft}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              onCreate();
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          placeholder={createPlaceholder}
          autoComplete="off"
        />
        <button type="button" className="topbar-btn" onClick={onCreate}>
          Tạo
        </button>
      </div>
    </div>
  );

  const handleBboxToolContextMenu = (event) => {
    event.preventDefault();
    if (!canEdit) return;
    setShowBoxClassPicker(false);
    setShowSegmentClassPicker(false);
    setShowBboxClassPicker((open) => {
      const next = !open;
      if (next) {
        setNewDrawClassDraft('');
        setTimeout(() => drawClassPickerInputRef.current?.focus(), 30);
      }
      return next;
    });
  };

  const handleSegmentToolContextMenu = (event) => {
    event.preventDefault();
    if (!canEdit) return;
    setShowBoxClassPicker(false);
    setShowBboxClassPicker(false);
    setShowSegmentClassPicker((open) => {
      const next = !open;
      if (next) {
        setNewDrawClassDraft('');
        setTimeout(() => drawClassPickerInputRef.current?.focus(), 30);
      }
      return next;
    });
  };

  const selectDrawBoxClass = (name) => {
    setDrawBoxClass(name);
    bumpRecentDrawClass(name);
    setShowBboxClassPicker(false);
    setShowSegmentClassPicker(false);
    setNewDrawClassDraft('');
    showToast(`Class vẽ mặc định: ${name}`);
  };

  const handleClassChipSelect = (name) => {
    if (!canEdit) return;
    selectDrawBoxClass(name);
  };

  const createDrawBoxClass = async () => {
    const canonical = await resolveLabelName(newDrawClassDraft);
    if (!canonical) return;
    selectDrawBoxClass(canonical);
  };

  const openBoxClassPicker = () => {
    if (!selectedBoxId) {
      showToast('Chọn một Bbox trước khi đổi class');
      return;
    }
    setShowBboxClassPicker(false);
    setShowSegmentClassPicker(false);
    setContextMenu(null);
    setBoxClassFilterDraft(boxClassDraft || '');
    setShowBoxClassPicker(true);
    setTimeout(() => {
      const input = boxClassPickerInputRef.current;
      if (!input) return;
      input.focus();
      input.select();
    }, 30);
  };

  const selectBoxClass = async (name) => {
    setBoxClassDraft(name);
    setBoxClassFilterDraft(name);
    setShowBoxClassPicker(false);
    await commitSelectedBoxClass(name);
  };

  const createBoxClass = async () => {
    const canonical = await resolveLabelName(boxClassFilterDraft);
    if (!canonical) return;
    setBoxClassDraft(canonical);
    setBoxClassFilterDraft(canonical);
    setShowBoxClassPicker(false);
    await commitSelectedBoxClass(canonical);
  };

  useEffect(() => {
    if (!showBboxClassPicker) return undefined;
    const closePicker = (event) => {
      if (event.target.closest('.bbox-class-popover') || event.target.closest('.bbox-tool-anchor') || event.target.closest('.box-track-tool-anchor')) return;
      setShowBboxClassPicker(false);
    };
    window.addEventListener('mousedown', closePicker);
    return () => window.removeEventListener('mousedown', closePicker);
  }, [showBboxClassPicker]);

  useEffect(() => {
    if (!showSegmentClassPicker) return undefined;
    const closePicker = (event) => {
      if (event.target.closest('.bbox-class-popover') || event.target.closest('.segment-tool-anchor')) return;
      setShowSegmentClassPicker(false);
    };
    window.addEventListener('mousedown', closePicker);
    return () => window.removeEventListener('mousedown', closePicker);
  }, [showSegmentClassPicker]);

  useEffect(() => {
    if (!showBoxClassPicker) return undefined;
    const closePicker = (event) => {
      if (event.target.closest('.bbox-class-popover') || event.target.closest('.box-class-anchor')) return;
      closeBoxClassPicker(true);
    };
    window.addEventListener('mousedown', closePicker);
    return () => window.removeEventListener('mousedown', closePicker);
  }, [showBoxClassPicker, boxClassDraft]);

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
    goToImage(currentIndex - 1);
  };

  const handleNextImage = () => {
    goToImage(currentIndex + 1);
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
      .filter((b) => b.visible !== false)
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
      w: Math.max(minBoxNorm(getImageLayoutRect()), maxX - minX),
      h: Math.max(minBoxNorm(getImageLayoutRect()), maxY - minY),
      caption: '',
      ocr: '',
      class: drawBoxClass,
      segment: segmentDraft.map((p) => [p.x, p.y]),
    };
    const next = annotations.map((item) =>
      item.id === currentImage.id ? { ...item, bboxes: [...(item.bboxes || []), newBox] } : item
    );
    setSelectedBoxId(newBox.id);
    setSegmentDraft([]);
    commitChange(next, 'Segment created');
    applyDefaultClassToBox(newBox.id, drawBoxClass);
    setActiveTool('pan');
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
        (async () => {
          let saved = false;
          if (pendingSaveRef.current) {
            clearTimeout(pendingSaveRef.current.timer);
            const data = pendingSaveRef.current.data;
            pendingSaveRef.current = null;
            saved = await saveAnnotations(data);
          } else {
            saved = await saveAnnotations(annotations);
          }
          if (saved) showToast('Đã lưu');
        })();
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
        case 't':
          event.preventDefault();
          if (!canEdit) {
            showToast('Chế độ chỉ xem: không thể vẽ Box Track');
            break;
          }
          setActiveTool('box-track');
          setSegmentDraft([]);
          showToast('Tool: Box Track — box sẽ copy từ ảnh này đến cuối');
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
          if (showBoxClassPicker) {
            closeBoxClassPicker(true);
            break;
          }
          if (showBboxClassPicker) {
            setShowBboxClassPicker(false);
            setNewDrawClassDraft('');
            break;
          }
          if (showSegmentClassPicker) {
            setShowSegmentClassPicker(false);
            setNewDrawClassDraft('');
            break;
          }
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
  }, [annotations, currentImage, history, redoHistory, selectedBoxId, activeTool, segmentDraft, canEdit, jobLock, showBoxClassPicker, showBboxClassPicker, showSegmentClassPicker]);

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
    setImageReady(false);
    const img = imageRef.current;
    if (img?.complete && img.naturalWidth > 0) {
      setNaturalImageSize({ w: img.naturalWidth, h: img.naturalHeight });
      setImageReady(true);
    }
  }, [currentImage?.path]);

  // Cuộn danh sách ảnh tới thumb đang chọn khi đổi ảnh (phím tắt hoặc slider).
  useEffect(() => {
    if (!imageListRef.current) return;
    const el = imageListRef.current.querySelector(`[data-image-index="${currentIndex}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [currentIndex]);

  // Cuộn danh sách box bên phải tới item đang chọn (từ canvas hoặc từ list).
  useEffect(() => {
    if (!selectedBoxId || !boxListRef.current) return;
    const el = boxListRef.current.querySelector(`[data-box-id="${selectedBoxId}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selectedBoxId, currentImage?.path]);

  useEffect(() => {
    if (activeTool !== 'segment') setSegmentCursor(null);
  }, [activeTool]);

  const isDrawTool = activeTool === 'bbox' || activeTool === 'box-track' || activeTool === 'segment';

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

  const handleImageContainerDoubleClick = (e) => {
    e.preventDefault();
    resetCanvasView();
  };

  // Drag and Resize handlers for Canvas boxes
  const beginBoxDrag = (e, target, action, rect, corner = 'se') => {
    setSelectedBoxId(target.id);
    setContextMenu(null);
    if (!canEdit) return;
    initialAnnosRef.current = annotations;
    setDragState({
      boxId: target.id,
      action,
      corner,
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

  const handleBoxMouseDown = (e, box, action, corner = 'se') => {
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
    beginBoxDrag(e, target, action, rect, corner);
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

    if (activeTool !== 'bbox' && activeTool !== 'box-track' || dragState) return;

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
      tool: activeTool,
      startFrameIndex: currentIndex,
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
        const minNorm = minBoxNorm({ width: dragState.imgWidth, height: dragState.imgHeight });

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
                const corner = dragState.corner || 'se';
                let x = dragState.boxX;
                let y = dragState.boxY;
                let w = dragState.boxW;
                let h = dragState.boxH;
                if (corner === 'se') {
                  w = Math.max(minNorm, Math.min(1 - x, dragState.boxW + dx));
                  h = Math.max(minNorm, Math.min(1 - y, dragState.boxH + dy));
                } else if (corner === 'sw') {
                  const newX = Math.max(0, Math.min(dragState.boxX + dragState.boxW - minNorm, dragState.boxX + dx));
                  w = dragState.boxX + dragState.boxW - newX;
                  x = newX;
                  h = Math.max(minNorm, Math.min(1 - y, dragState.boxH + dy));
                } else if (corner === 'ne') {
                  w = Math.max(minNorm, Math.min(1 - x, dragState.boxW + dx));
                  const newY = Math.max(0, Math.min(dragState.boxY + dragState.boxH - minNorm, dragState.boxY + dy));
                  h = dragState.boxY + dragState.boxH - newY;
                  y = newY;
                } else if (corner === 'nw') {
                  const newX = Math.max(0, Math.min(dragState.boxX + dragState.boxW - minNorm, dragState.boxX + dx));
                  w = dragState.boxX + dragState.boxW - newX;
                  x = newX;
                  const newY = Math.max(0, Math.min(dragState.boxY + dragState.boxH - minNorm, dragState.boxY + dy));
                  h = dragState.boxY + dragState.boxH - newY;
                  y = newY;
                }
                return { ...b, x, y, w, h };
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
        const minNorm = minBoxNorm(drawState.rect);
        if (tempBox && tempBox.w > minNorm && tempBox.h > minNorm) {
          const newBox = {
            id: Date.now(),
            x: tempBox.x,
            y: tempBox.y,
            w: tempBox.w,
            h: tempBox.h,
            caption: '',
            ocr: '',
            class: drawBoxClass,
            segment: [],
          };
          const isTrack = drawState.tool === 'box-track';
          const next = isTrack
            ? addBoxTrackFromFrame(annotations, newBox, drawState.startFrameIndex ?? currentIndex)
            : annotations.map((item) =>
              item.id === currentImage.id ? { ...item, bboxes: [...(item.bboxes || []), newBox] } : item
            );
          setSelectedBoxId(newBox.id);
          commitChange(next, isTrack ? 'Box Track created' : 'Bbox created');
          applyDefaultClassToBox(newBox.id, drawBoxClass);
          if (isTrack) {
            const from = (drawState.startFrameIndex ?? currentIndex) + 1;
            const to = annotations.length;
            showToast(`Box Track: ảnh ${from}–${to}`);
          }
          setActiveTool('pan');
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
  }, [dragState, drawState, tempBox, annotations, currentImage, currentIndex, drawBoxClass]);

  const shellClass = `app-shell${sidebarCollapsed ? ' sidebar-collapsed' : ''}`;
  const sidebarClass = `sidebar${sidebarCollapsed ? ' collapsed' : ''}`;

  const renderSidebarHeader = (brandTitle) => (
    <div className="sidebar-header">
      {!sidebarCollapsed && <h2 className="sidebar-brand">{brandTitle}</h2>}
      <button
        type="button"
        className="sidebar-collapse-toggle"
        onClick={() => setSidebarCollapsed((v) => !v)}
        title={sidebarCollapsed ? 'Mở rộng sidebar' : 'Thu gọn sidebar'}
        aria-label={sidebarCollapsed ? 'Mở rộng sidebar' : 'Thu gọn sidebar'}
      >
        <span aria-hidden="true">{sidebarCollapsed ? '»' : '«'}</span>
      </button>
    </div>
  );

  const renderSidebarFooter = ({ showAdmin = false } = {}) => (
    <div className="sidebar-footer">
      {showAdmin && user?.role === 'admin' && (
        <button
          type="button"
          className="sidebar-btn sidebar-admin-btn"
          onClick={() => setShowAdminModal(true)}
          title="Admin Settings"
        >
          <ToolIconAdmin />
          {!sidebarCollapsed && <span className="sidebar-btn-label">Admin Settings</span>}
        </button>
      )}
      <button type="button" className="btn-logout" onClick={handleLogout} title="Sign Out">
        <ToolIconLogout />
        {!sidebarCollapsed && <span className="sidebar-btn-label">Sign Out</span>}
      </button>
    </div>
  );

  const renderExportModal = () => {
    if (!exportModal) return null;
    const { scope, jobId } = exportModal;
    const title = scope === 'task'
      ? `Export ${selectedTask ? taskLabel(selectedTask) : 'Task'}`
      : scope === 'jobs'
        ? `Export ${selectedExportJobIds.size} job${selectedExportJobIds.size !== 1 ? 's' : ''}`
        : `Export Job #${jobId}`;

    return (
      <div className="admin-overlay" onClick={closeExportModal}>
        <div className="admin-modal export-modal" onClick={(e) => e.stopPropagation()}>
          <div className="admin-modal-header">
            <h2>{title}</h2>
            <button type="button" className="admin-close" onClick={closeExportModal}>×</button>
          </div>
          <div className="admin-body export-modal-body">
            <label className="export-modal-option">
              <input
                type="checkbox"
                checked={exportOptions.includeImages}
                onChange={(e) => setExportOptions((prev) => ({ ...prev, includeImages: e.target.checked }))}
              />
              <span>Kèm ảnh</span>
            </label>
            <div className="export-modal-group">
              <div className="export-modal-group-title">Box export</div>
              <label className="export-modal-option">
                <input
                  type="radio"
                  name="boxFilter"
                  checked={exportOptions.boxFilter === 'all'}
                  onChange={() => setExportOptions((prev) => ({ ...prev, boxFilter: 'all' }))}
                />
                <span>Tất cả box</span>
              </label>
              <label className="export-modal-option">
                <input
                  type="radio"
                  name="boxFilter"
                  checked={exportOptions.boxFilter === 'visible'}
                  onChange={() => setExportOptions((prev) => ({ ...prev, boxFilter: 'visible' }))}
                />
                <span>Chỉ box visible</span>
              </label>
              <label className="export-modal-option">
                <input
                  type="radio"
                  name="boxFilter"
                  checked={exportOptions.boxFilter === 'invisible'}
                  onChange={() => setExportOptions((prev) => ({ ...prev, boxFilter: 'invisible' }))}
                />
                <span>Chỉ box invisible</span>
              </label>
            </div>
            <div className="export-modal-actions">
              <button type="button" className="topbar-btn" onClick={closeExportModal}>Hủy</button>
              <button type="button" className="topbar-btn success" onClick={confirmExport}>Export</button>
            </div>
          </div>
        </div>
      </div>
    );
  };

  const renderAdminModal = () => (
    showAdminModal ? (
      <div className="admin-overlay" onClick={closeAdminModal}>
        <div className="admin-modal admin-modal--users" onClick={(e) => e.stopPropagation()}>
          <div className="admin-modal-header">
            <h2>Quản lý Users</h2>
            <button type="button" className="admin-close" onClick={closeAdminModal}>×</button>
          </div>
          <div className="admin-body admin-users-split">
            <form ref={adminFormRef} onSubmit={handleSaveUser} className="admin-card admin-users-form">
              <h4>{editingUsername ? `Sửa user: ${editingUsername}` : 'Tạo user mới'}</h4>
              <input
                value={userForm.username}
                onChange={(e) => setUserForm({ ...userForm, username: e.target.value })}
                placeholder="Username"
                required
                disabled={!!editingUsername}
              />
              <input
                type="password"
                value={userForm.password}
                onChange={(e) => setUserForm({ ...userForm, password: e.target.value })}
                placeholder={editingUsername ? 'Mật khẩu mới (để trống nếu không đổi)' : 'Password'}
                required={!editingUsername}
              />
              <select value={userForm.role} onChange={(e) => handleUserFormRoleChange(e.target.value)}>
                <option value="annotator">Annotator</option>
                <option value="reviewer">Reviewer</option>
                <option value="admin">Admin</option>
              </select>
              <select
                value={userForm.supervisor_username}
                onChange={(e) => setUserForm({ ...userForm, supervisor_username: e.target.value })}
              >
                <option value="">— Không có supervisor —</option>
                {eligibleSupervisors.map((u) => (
                  <option key={u.username} value={u.username}>
                    {u.username} ({roleLabel(u.role)})
                  </option>
                ))}
              </select>
              <div className="admin-form-actions">
                {editingUsername && (
                  <button type="button" className="topbar-btn" onClick={resetUserForm}>
                    Tạo mới
                  </button>
                )}
                <button type="submit">{editingUsername ? 'Lưu thay đổi' : 'Tạo user'}</button>
              </div>
            </form>

            <div
              className="admin-users-list-panel"
              style={adminListHeight ? { height: `${adminListHeight}px` } : undefined}
            >
              <h4 className="admin-users-list-title">Danh sách ({users.length})</h4>
              <div className="admin-users-list">
                {users.length === 0 && (
                  <div className="admin-users-empty">Chưa có user nào</div>
                )}
                {users.map((u) => (
                  <div
                    key={u.username}
                    className={`admin-user-row${editingUsername === u.username ? ' active' : ''}`}
                  >
                    <button
                      type="button"
                      className="admin-user-row-main"
                      onClick={() => selectUserForEdit(u)}
                    >
                      <span className="admin-user-name">{u.username}</span>
                      <span className={rolePillClass(u.role)}>{roleLabel(u.role)}</span>
                    </button>
                    <button
                      type="button"
                      className="admin-user-delete topbar-btn danger"
                      disabled={u.username === user?.username}
                      title={u.username === user?.username ? 'Không thể xóa chính mình' : 'Xóa user'}
                      onClick={(e) => handleDeleteUser(u.username, e)}
                    >
                      <ToolIconTrash />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    ) : null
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
          {renderSidebarHeader('Admin')}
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
                <button
                  type="button"
                  className="topbar-btn import-btn"
                  disabled={isImportingLabels}
                  onClick={() => setShowImportLabelsForm((v) => !v)}
                >
                  Import
                </button>
                <button
                  type="button"
                  className="topbar-btn success"
                  onClick={() => openExportModal('task')}
                >
                  Export
                </button>
                <button className="topbar-btn danger" onClick={handleDeleteTask}>Delete Task</button>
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
                  <>
                    <div className="jobs-export-toolbar">
                      <label className="jobs-export-pick-all" title="Chọn/bỏ chọn tất cả job trong task">
                        <input
                          type="checkbox"
                          checked={allExportJobsSelected}
                          onChange={toggleExportAllJobs}
                          aria-label="Chọn tất cả job để export"
                        />
                        <span>
                          Chọn tất cả ({selectedExportJobIds.size}/{filteredTaskJobs.length})
                        </span>
                      </label>
                      <div className="jobs-export-actions">
                        <div className="jobs-filter-anchor">
                          <button
                            type="button"
                            className={`topbar-btn filter-btn${showJobFilterPanel || hasActiveJobFilters ? ' active' : ''}`}
                            onClick={() => setShowJobFilterPanel((v) => !v)}
                          >
                            Filter
                          </button>
                          {showJobFilterPanel && (
                            <div className="jobs-filter-popover">
                              <div className="jobs-filter-keys">
                                {JOB_FILTER_FIELDS.map(({ key, label }) => (
                                  <button
                                    key={key}
                                    type="button"
                                    className={`job-filter-key${jobFilters[key].enabled ? ' active' : ''}`}
                                    onClick={() => toggleJobFilterKey(key)}
                                  >
                                    {label}
                                  </button>
                                ))}
                              </div>
                              {JOB_FILTER_FIELDS.filter(({ key }) => jobFilters[key].enabled).map(({ key, label }) => (
                                <div key={key} className="jobs-filter-field">
                                  <label className="jobs-filter-field-label" htmlFor={`job-filter-${key}`}>{label}</label>
                                  <div className="jobs-filter-input-wrap">
                                    <input
                                      id={`job-filter-${key}`}
                                      value={jobFilters[key].query}
                                      onChange={(e) => setJobFilterQuery(key, e.target.value)}
                                      onFocus={() => setJobFilterFocusKey(key)}
                                      onBlur={() => setTimeout(() => setJobFilterFocusKey((prev) => (prev === key ? null : prev)), 150)}
                                      placeholder={label}
                                      autoComplete="off"
                                    />
                                    {jobFilterFocusKey === key && getJobFilterSuggestions(key, jobFilters[key].query).length > 0 && (
                                      <div className="jobs-filter-suggestions">
                                        {getJobFilterSuggestions(key, jobFilters[key].query).map((suggestion) => (
                                          <button
                                            key={`${key}-${suggestion}`}
                                            type="button"
                                            onMouseDown={(e) => {
                                              e.preventDefault();
                                              applyJobFilterSuggestion(key, suggestion);
                                            }}
                                          >
                                            {suggestion}
                                          </button>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                </div>
                              ))}
                              {hasActiveJobFilters && (
                                <button type="button" className="topbar-btn jobs-filter-clear" onClick={clearJobFilters}>
                                  Bỏ lọc
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                        <button
                          type="button"
                          className={`topbar-btn export-btn${selectedExportJobIds.size > 0 ? ' success' : ''}`}
                          disabled={selectedExportJobIds.size === 0}
                          onClick={() => openExportModal('jobs')}
                        >
                          Export
                        </button>
                      </div>
                    </div>
                    <div className="jobs-table-wrap">
                    <table className="jobs-table">
                      <thead>
                        <tr>
                          <th className="col-job-pick" aria-label="Chọn job" />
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
                        {filteredTaskJobs.map((job) => (
                          <tr key={job.id}>
                            <td className="col-job-pick">
                              <input
                                type="checkbox"
                                checked={selectedExportJobIds.has(job.id)}
                                onChange={() => toggleExportJobPick(job.id)}
                                aria-label={`Chọn job #${job.id} để export`}
                              />
                            </td>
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
                              <button
                                type="button"
                                className="topbar-btn success"
                                onClick={() => openExportModal('job', job.id)}
                              >
                                Export
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {!filteredTaskJobs.length && hasActiveJobFilters && (
                    <div className="dashboard-note">Không có job nào khớp với bộ lọc hiện tại.</div>
                  )}
                  </>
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

        {renderAdminModal()}
        {renderExportModal()}
      </div>
    );
  }

  if (view === 'dashboard') {
    return (
      <div className={shellClass}>
        <aside className={sidebarClass}>
          {renderSidebarHeader('Dashboard')}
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
        {renderSidebarHeader('Image Captioning')}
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
                      if (selectedJobId === job.id) return;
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
                    if (selectedJobId === job.id) return;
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
              <button
                type="button"
                className="topbar-sub topbar-image-name topbar-image-name-btn"
                title={`${filenameFromPath(currentImage.path)} — bấm để copy`}
                onClick={copyImageFilename}
              >
                {filenameFromPath(currentImage.path)}
              </button>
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

        {annotations.length > 0 && (
          <div className="image-progress-bar">
            <span className="image-progress-label">
              Ảnh {currentIndex + 1}/{annotations.length}
              {' '}({Math.round(((currentIndex + 1) / annotations.length) * 100)}%)
            </span>
            <input
              type="range"
              className="image-progress-slider"
              min={0}
              max={Math.max(0, annotations.length - 1)}
              value={currentIndex}
              disabled={annotations.length <= 1}
              onChange={(e) => goToImage(Number(e.target.value))}
              aria-label="Chuyển ảnh"
            />
          </div>
        )}

        {/* Content Body */}
        <div className="workspace-body">
          {/* Thumbnail/Image Selector */}
          <div className="image-list" ref={imageListRef}>
            <div className="image-list-header">Images ({annotations.length})</div>
            {annotations.map((image, index) => (
              <button
                key={image.id}
                data-image-index={index}
                className={`img-thumb-btn ${index === currentIndex ? 'active' : ''}`}
                onClick={() => goToImage(index)}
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
                  className={`image-container${renderedImageSize ? '' : ' image-container--pending'}${imageReady ? ' image-container--ready' : ''}${isDrawTool ? ' image-container--draw-mode' : ''}`}
                  onMouseDown={handleStageMouseDown}
                  onMouseMove={handleStageMouseMove}
                  onContextMenu={handleStageContextMenu}
                  onDoubleClick={handleImageContainerDoubleClick}
                  style={{
                    cursor: drawState || activeTool === 'bbox' || activeTool === 'box-track'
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
                    onLoad={(e) => {
                      setNaturalImageSize({ w: e.target.naturalWidth, h: e.target.naturalHeight });
                      setImageReady(true);
                    }}
                  />
                  {imageReady && visibleBoxes.map((box) => {
                    const color = classColor(box.class);
                    const isSelected = selectedBoxId === box.id;
                    const borderPx = uiScale(isSelected ? BOX_BORDER_SELECTED_PX : BOX_BORDER_PX);
                    const cornerPx = uiScale(BOX_CORNER_PX);
                    const tagScale = uiScale(1);
                    return (
                      <div
                        key={box.id}
                        className={`box-overlay ${isSelected ? 'selected' : ''}`}
                        style={{
                          left: `${box.x * 100}%`,
                          top: `${box.y * 100}%`,
                          width: `${box.w * 100}%`,
                          height: `${box.h * 100}%`,
                          borderStyle: 'solid',
                          borderColor: color || 'var(--box-color, #38bdf8)',
                          borderWidth: `${borderPx}px`,
                          ...(isSelected
                            ? {
                                boxShadow: `0 0 0 ${uiScale(1)}px rgba(255, 255, 255, 0.28), 0 0 ${uiScale(10)}px ${hexToRgba(color || '#38bdf8', 0.2)}`,
                              }
                            : {}),
                          ...(color
                            ? {
                                '--box-color': color,
                                '--box-bg': hexToRgba(color, 0.1),
                                '--box-bg-hover': hexToRgba(color, 0.22),
                              }
                            : {}),
                        }}
                        onMouseDown={
                          isSelected && !isDrawTool
                            ? (e) => handleBoxMouseDown(e, box, 'move')
                            : undefined
                        }
                        onContextMenu={(e) => handleBoxContextMenu(e, box)}
                        onDoubleClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setDragState(null);
                          resetCanvasView();
                        }}
                      >
                        {box.class && (
                          <span
                            className="box-class-tag"
                            style={{
                              ...(color ? { background: color } : {}),
                              transform: `scale(${tagScale})`,
                              transformOrigin: 'bottom left',
                            }}
                          >
                            {box.class}
                          </span>
                        )}
                        {(box.caption || box.ocr) && (
                          <span
                            className="box-caption"
                            style={{
                              transform: `scale(${tagScale})`,
                              transformOrigin: 'top left',
                            }}
                          >
                            {box.caption || box.ocr}
                          </span>
                        )}
                        {isSelected && BOX_CORNERS.map((corner) => (
                          <div
                            key={corner}
                            className={`box-corner-handle box-corner-${corner}`}
                            style={{
                              width: `${cornerPx}px`,
                              height: `${cornerPx}px`,
                              background: color || '#f59e0b',
                              boxShadow: `0 0 0 ${uiScale(1)}px rgba(255, 255, 255, 0.35)`,
                            }}
                            onMouseDown={(e) => handleBoxMouseDown(e, box, 'resize', corner)}
                          />
                        ))}
                      </div>
                    );
                  })}

                  {imageReady && (
                  <>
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
                            width: `${uiScale(SEGMENT_POINT_PX)}px`,
                            height: `${uiScale(SEGMENT_POINT_PX)}px`,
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
                        width: `${uiScale(SEGMENT_POINT_PX)}px`,
                        height: `${uiScale(SEGMENT_POINT_PX)}px`,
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
                        border: `${uiScale(2)}px dashed #f59e0b`,
                        background: 'rgba(245,158,11,0.06)',
                      }}
                    />
                  )}
                  </>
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
            <div className="props-header">Annotation</div>
            <div className="props-body">
              <div className="prop-field box-list-field">
                <div className="box-list-field-header">
                  <span className="prop-label">
                    Boxes ({currentImage ? (currentImage.bboxes || []).length : 0})
                  </span>
                  <button
                    type="button"
                    className={`box-list-eye box-list-eye--all${allBoxesVisible ? '' : ' off'}`}
                    title={allBoxesVisible ? 'Ẩn tất cả box trên canvas' : 'Hiện tất cả box trên canvas'}
                    disabled={!canEdit || !currentImage || (currentImage.bboxes || []).length === 0}
                    onClick={toggleAllBoxesVisibility}
                  >
                    <ToolIconEye off={!allBoxesVisible} />
                  </button>
                </div>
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
                    const isHidden = box.visible === false;
                    const label = box.class || DEFAULT_BOX_CLASS;
                    const hint = box.caption || box.ocr;
                    return (
                      <div
                        key={box.id}
                        className={`box-list-item${isSelected ? ' active' : ''}${isHidden ? ' box-list-item--hidden' : ''}`}
                      >
                        <button
                          type="button"
                          data-box-id={box.id}
                          className="box-list-select"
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
                        <button
                          type="button"
                          className={`box-list-eye${isHidden ? ' off' : ''}`}
                          title={isHidden ? 'Hiện box trên canvas' : 'Ẩn box trên canvas'}
                          disabled={!canEdit}
                          onClick={() => toggleBoxVisibility(box.id)}
                        >
                          <ToolIconEye off={isHidden} />
                        </button>
                      </div>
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
                  {orderedTaskLabels.map((l) => (
                    <span
                      key={l.name}
                      className={`class-chip${drawBoxClass === l.name ? ' class-chip--active' : ''}`}
                      style={{ '--chip-color': classColor(l.name) }}
                    >
                      <button
                        type="button"
                        className="class-chip-select"
                        title={canEdit ? `Đặt class vẽ mặc định: ${l.name}` : l.name}
                        disabled={!canEdit}
                        onClick={() => handleClassChipSelect(l.name)}
                      >
                        <span className="class-chip-name">{l.name}</span>
                      </button>
                      {canEdit && (
                        <button
                          type="button"
                          className="class-chip-delete"
                          title={`Xóa nhãn ${l.name}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteTaskLabel(l.name);
                          }}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </div>

              <div className="prop-actions" style={{ marginTop: '1rem' }}>
                <button
                  className="topbar-btn success"
                  onClick={advanceJob}
                  disabled={!canEdit}
                  title={canEdit ? '' : 'Chế độ chỉ xem'}
                >
                  Completed
                </button>
                {(user?.role === 'reviewer' || user?.role === 'admin') && (
                  <button
                    className="topbar-btn danger"
                    onClick={rejectJob}
                    disabled={!canEdit}
                    title={canEdit ? '' : 'Chế độ chỉ xem'}
                  >
                    Rejected
                  </button>
                )}
              </div>
            </div>
          </aside>
        </div>

        {/* Footer Caption & Box Editor */}
        <footer className="caption-bar">
          <div className="tool-panel">
            <div className="bbox-tool-anchor">
              <button
                type="button"
                className={`tool-btn ${activeTool === 'bbox' ? 'active' : ''}`}
                title={canEdit ? `Bbox (B) — class: ${drawBoxClass}. Chuột phải để đổi class mặc định` : 'Chế độ chỉ xem'}
                disabled={!canEdit}
                onClick={() => { setActiveTool('bbox'); setSegmentDraft([]); }}
                onContextMenu={handleBboxToolContextMenu}
              >
                <ToolIconBbox />
                <span>Bbox</span>
                {drawBoxClass !== DEFAULT_BOX_CLASS && (
                  <span className="tool-btn-class-tag">{drawBoxClass}</span>
                )}
              </button>
              {showBboxClassPicker && activeTool === 'bbox' && renderClassPickerPopover({
                title: 'Class khi vẽ box',
                options: filteredDrawClassOptions,
                activeName: drawBoxClass,
                draft: newDrawClassDraft,
                onDraftChange: setNewDrawClassDraft,
                onSelect: selectDrawBoxClass,
                onCreate: createDrawBoxClass,
                inputRef: drawClassPickerInputRef,
              })}
            </div>
            <div className="box-track-tool-anchor">
              <button
                type="button"
                className={`tool-btn ${activeTool === 'box-track' ? 'active' : ''}`}
                title={canEdit ? `Box Track (T) — class: ${drawBoxClass}. Kéo vẽ box copy đến cuối job` : 'Chế độ chỉ xem'}
                disabled={!canEdit}
                onClick={() => { setActiveTool('box-track'); setSegmentDraft([]); }}
                onContextMenu={handleBboxToolContextMenu}
              >
                <ToolIconBoxTrack />
                <span>Track</span>
                {drawBoxClass !== DEFAULT_BOX_CLASS && (
                  <span className="tool-btn-class-tag">{drawBoxClass}</span>
                )}
              </button>
              {showBboxClassPicker && activeTool === 'box-track' && renderClassPickerPopover({
                title: 'Class khi vẽ Box Track',
                options: filteredDrawClassOptions,
                activeName: drawBoxClass,
                draft: newDrawClassDraft,
                onDraftChange: setNewDrawClassDraft,
                onSelect: selectDrawBoxClass,
                onCreate: createDrawBoxClass,
                inputRef: drawClassPickerInputRef,
              })}
            </div>
            <div className="segment-tool-anchor">
              <button
                type="button"
                className={`tool-btn ${activeTool === 'segment' ? 'active' : ''}`}
                title={canEdit ? `Segment (S), Enter để đóng — class: ${drawBoxClass}. Chuột phải để đổi class` : 'Chế độ chỉ xem'}
                disabled={!canEdit}
                onClick={() => { setActiveTool('segment'); setSegmentDraft([]); }}
                onContextMenu={handleSegmentToolContextMenu}
              >
                <ToolIconSegment /><span>Segment</span>
                {drawBoxClass !== DEFAULT_BOX_CLASS && (
                  <span className="tool-btn-class-tag">{drawBoxClass}</span>
                )}
              </button>
              {showSegmentClassPicker && renderClassPickerPopover({
                title: 'Class khi vẽ segment',
                options: filteredDrawClassOptions,
                activeName: drawBoxClass,
                draft: newDrawClassDraft,
                onDraftChange: setNewDrawClassDraft,
                onSelect: selectDrawBoxClass,
                onCreate: createDrawBoxClass,
                inputRef: drawClassPickerInputRef,
              })}
            </div>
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
            <div className="tool-zoom" title="Double-click ảnh để về 100%">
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
          <div className="caption-group box-class-anchor">
            <span className="caption-label">Bbox Class (C)</span>
            <div className="box-class-field">
              <div className={`box-class-input-wrap${!selectedBoxId || !canEdit ? ' is-disabled' : ''}`}>
                <span
                  className="bbox-class-dot"
                  style={{ background: classColor(boxClassFilterDraft || boxClassDraft) || 'var(--text-muted)' }}
                />
                <input
                  ref={boxClassPickerInputRef}
                  className="box-class-input"
                  value={boxClassFilterDraft}
                  onChange={(e) => {
                    setBoxClassFilterDraft(e.target.value);
                    setShowBoxClassPicker(true);
                  }}
                  onFocus={() => {
                    if (!selectedBoxId || !canEdit) return;
                    setShowBoxClassPicker(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      createBoxClass();
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      closeBoxClassPicker(true);
                    }
                  }}
                  placeholder={selectedBoxId ? 'Gõ để lọc class...' : 'Chọn hoặc vẽ 1 Bbox'}
                  disabled={!selectedBoxId || !canEdit}
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              {renderBoxClassSuggestions()}
            </div>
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
          <button onClick={() => { setContextMenu(null); openBoxClassPicker(); }}>Class <span>C</span></button>
        </div>
      )}

      {renderAdminModal()}
      {renderExportModal()}

      {/* Pop-up message/toast notifications */}
      {message && <div className="toast">{message}</div>}
    </div>
  );
}

export default App;
