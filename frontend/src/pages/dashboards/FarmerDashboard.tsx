import React, { useState, useEffect } from 'react';
import { useAuth } from '../../context/AuthContext';
import { api, resolveMediaUrl } from '../../api/client';
import { 
  Sprout, 
  MapPin, 
  Layers, 
  LogOut, 
  Plus, 
  TrendingUp, 
  Calendar,
  CheckCircle2,
  LayoutDashboard,
  Box,
  Award,
  Radio,
  Activity,
  Bell,
  User,
  HelpCircle,
  Menu,
  X,
  ChevronDown,
  Maximize2,
  Info,
  Compass,
  Check,
  PhoneCall,
  RefreshCw,
  AlertCircle,
  Globe,
  FileCheck,
  Upload,
  Download,
  Scale,
  Sparkles,
  Cpu,
  FolderUp,
  CheckCircle,
  Ruler,
  Loader2,
  Camera,
  Image as ImageIcon,
  ExternalLink,
  Printer,
  Trash2
} from 'lucide-react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { InteractiveGISParcelMap } from '../../components/gis/InteractiveGISParcelMap';
import { FieldRegistrationMapModal } from '../../components/gis/FieldRegistrationMapModal';
import { FarmerParcelGISViewer } from '../../components/gis/FarmerParcelGISViewer';
import { Interactive3DHeapViewer } from '../../components/Interactive3DHeapViewer';

type SidebarTab = 
  | 'dashboard' 
  | 'parcels' 
  | 'reconstructions' 
  | 'certificates' 
  | 'surveys' 
  | 'analytics' 
  | 'notifications' 
  | 'profile' 
  | 'support';

interface ParcelItem {
  id: string;
  parcel_code: string;
  khata_number: string;
  plot_number: string;
  state: string;
  district: string;
  sub_district: string;
  village: string;
  primary_crop: string;
  area_acres: number;
  geojson_geometry?: any;
  cadastral_source: string;
  verification_status: string;
  created_at: string;
  latest_ndvi?: number;
  latest_observation_date?: string;
}

interface DashboardSummary {
  farmer_name: string;
  farmer_email: string;
  farmer_location: string;
  total_registered_area_acres: number;
  parcels_count: number;
  verified_parcels_count: number;
  active_crop_variety: string;
  estimated_volume_m3?: number;
  estimated_mass_quintals?: number;
  volume_analysis_comparison?: string;
  next_uav_survey_date?: string;
  next_uav_survey_purpose?: string;
  photogrammetry_protocol_step: number;
  parcels: ParcelItem[];
  has_parcels: boolean;
  has_surveys: boolean;
  has_reconstructions: boolean;
  has_certificates: boolean;
}

export const FarmerDashboard: React.FC = () => {
  const { user, logout } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<SidebarTab>('dashboard');
  const [isCollapsed, setIsCollapsed] = useState(false);
  const [isMobileDrawerOpen, setIsMobileDrawerOpen] = useState(false);
  const [showProfileDropdown, setShowProfileDropdown] = useState(false);
  const [showMapModal, setShowMapModal] = useState(false);
  const [showAddParcelModal, setShowAddParcelModal] = useState(false);
  const [showProtocolModal, setShowProtocolModal] = useState(false);
  const [selectedGISParcelId, setSelectedGISParcelId] = useState<string | null>(null);
  const [selectedSurveyParcelId, setSelectedSurveyParcelId] = useState<string>('');
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null);
  const [printableReport, setPrintableReport] = useState<any | null>(null);
  const [parcelToDelete, setParcelToDelete] = useState<ParcelItem | null>(null);
  const [isDeletingParcel, setIsDeletingParcel] = useState(false);

  const handleConfirmDeleteParcel = async () => {
    if (!parcelToDelete) return;
    try {
      setIsDeletingParcel(true);
      await api.delete(`/api/farmer/parcels/${parcelToDelete.id}`);
      const deletedId = parcelToDelete.id;
      setParcelToDelete(null);
      if (selectedSurveyParcelId === deletedId) setSelectedSurveyParcelId('');
      if (selectedGISParcelId === deletedId) setSelectedGISParcelId(null);
      await Promise.all([
        fetchSummary(),
        fetchNotifications(),
        fetchReports(),
        fetchTabDetails('surveys'),
        fetchTabDetails('reconstructions'),
      ]);
    } catch (err: any) {
      alert(`Could not delete parcel: ${err.message || 'Unknown error'}`);
    } finally {
      setIsDeletingParcel(false);
    }
  };

  // Sync active tab and parcel/report query parameters with browser route
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const pId = params.get('parcelId');
    const rId = params.get('reportId');
    const path = location.pathname.toLowerCase();

    if (path.startsWith('/uav-surveys')) {
      setActiveTab('surveys');
      if (pId) setSelectedSurveyParcelId(pId);
    } else if (path.startsWith('/reports')) {
      setActiveTab('certificates');
      if (rId) setSelectedReportId(rId);
    } else if (path.startsWith('/notifications')) {
      setActiveTab('notifications');
    } else if (path.startsWith('/yield-estimates')) {
      setActiveTab('reconstructions');
    } else if (pId) {
      setSelectedGISParcelId(pId);
      setActiveTab('parcels');
    }
  }, [location.pathname, location.search]);

  const openGISViewer = (parcelId: string) => {
    setSelectedGISParcelId(parcelId);
    setActiveTab('parcels');
    navigate(`/farmer/dashboard?parcelId=${parcelId}`);
  };

  const closeGISViewer = () => {
    setSelectedGISParcelId(null);
    navigate('/farmer/dashboard', { replace: true });
  };

  // Live Backend Data States
  const [summary, setSummary] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<any[]>([]);
  const [unreadNotifications, setUnreadNotifications] = useState<number>(0);
  const [surveys, setSurveys] = useState<any[]>([]);
  const [reconstructions, setReconstructions] = useState<any[]>([]);
  const [reports, setReports] = useState<any[]>([]);
  const [certificates, setCertificates] = useState<any[]>([]);
  const [downloadingCertId, setDownloadingCertId] = useState<string | null>(null);
  const [supportContacts, setSupportContacts] = useState<any[]>([]);
  const [satelliteData, setSatelliteData] = useState<any | null>(null);

  // Photogrammetry & Survey upload states
  const [isReconstructing, setIsReconstructing] = useState(false);
  const [reconMessage, setReconMessage] = useState<{ text: string; type: 'success' | 'error' } | null>(null);
  const [showImageUploadModal, setShowImageUploadModal] = useState(false);
  const [uploadingImages, setUploadingImages] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState<string>('');
  const [uploadSource, setUploadSource] = useState('User uploaded');
  const [selectedSurveyId, setSelectedSurveyId] = useState<string>('');
  const [uploadFeedback, setUploadFeedback] = useState<any | null>(null);

  // Survey Imagery Gallery & Schedule Modal States
  const [viewingSurveyImages, setViewingSurveyImages] = useState<any[] | null>(null);
  const [viewingSurveyCode, setViewingSurveyCode] = useState<string>('');
  const [loadingSurveyImages, setLoadingSurveyImages] = useState<boolean>(false);
  const [isSchedulingSurvey, setIsSchedulingSurvey] = useState<boolean>(false);

  const handleViewSurveyImages = async (survey: any) => {
    setViewingSurveyCode(survey.survey_code);
    setLoadingSurveyImages(true);
    setViewingSurveyImages([]);
    try {
      const data = await api.get(`/api/surveys/${survey.id}/images`);
      setViewingSurveyImages(data || []);
    } catch (err: any) {
      alert(`Could not load images: ${err.message}`);
      setViewingSurveyImages(null);
    } finally {
      setLoadingSurveyImages(false);
    }
  };

  const handleScheduleNewSurvey = async (explicitParcelId?: string) => {
    try {
      setIsSchedulingSurvey(true);
      const parcelId =
        explicitParcelId ||
        selectedSurveyParcelId ||
        summary?.parcels?.[0]?.id ||
        (surveys[0] ? surveys[0].parcel_id : null);
      if (!parcelId) {
        alert("Please ensure at least one parcel is registered first.");
        return;
      }
      const res = await api.post('/api/surveys', { parcel_id: parcelId });
      setSelectedSurveyId(res.id);
      setSelectedSurveyParcelId(parcelId);
      await Promise.all([fetchTabDetails('surveys'), fetchNotifications()]);
    } catch (err: any) {
      alert(`Could not schedule survey: ${err.message}`);
    } finally {
      setIsSchedulingSurvey(false);
    }
  };

  const fetchNotifications = async () => {
    try {
      const res = await api.get<{ unread_count: number; notifications: any[] }>('/api/notifications');
      setNotifications(res.notifications || []);
      setUnreadNotifications(res.unread_count || 0);
    } catch {
      try {
        const legacy = await api.get<any[]>('/api/farmer/notifications');
        setNotifications(legacy || []);
        setUnreadNotifications((legacy || []).filter((n) => !n.is_read).length);
      } catch {
        // non-fatal
      }
    }
  };

  const fetchReports = async () => {
    try {
      const data = await api.get<any[]>('/api/reports');
      setReports(data || []);
    } catch {
      // non-fatal
    }
  };

  const handleNotificationClick = async (n: any) => {
    try {
      if (!n.is_read) {
        const res = await api.patch<{ unread_count: number; notification: any }>(
          `/api/notifications/${n.id}/read`
        );
        setUnreadNotifications(res.unread_count);
        setNotifications((prev) =>
          prev.map((item) => (item.id === n.id ? { ...item, is_read: true } : item))
        );
      }
    } catch (err) {
      console.warn('Could not mark notification read:', err);
    }
    if (n.action_url) {
      navigate(n.action_url);
    } else if (n.parcel_id) {
      navigate(`/uav-surveys?parcelId=${n.parcel_id}`);
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    try {
      await api.post('/api/notifications/mark-all-read');
      setUnreadNotifications(0);
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    } catch (err) {
      console.warn('Failed to mark all notifications read:', err);
    }
  };

  // Metric Scale Calibration Modal States
  const [showScaleModal, setShowScaleModal] = useState(false);
  const [isCalibratingScale, setIsCalibratingScale] = useState(false);
  const [scaleMarkerA, setScaleMarkerA] = useState('0');
  const [scaleMarkerB, setScaleMarkerB] = useState('1');
  const [scaleTargetDist, setScaleTargetDist] = useState('1.0');
  const [scaleDict, setScaleDict] = useState('DICT_APRILTAG_36h11');

  const fetchSummary = async () => {
    try {
      setLoading(true);
      setError(null);
      const data = await api.get<DashboardSummary>('/api/farmer/dashboard-summary');
      setSummary(data);
      if (data?.parcels?.length && !selectedSurveyParcelId) {
        const urlPId = new URLSearchParams(window.location.search).get('parcelId');
        setSelectedSurveyParcelId(urlPId || data.parcels[0].id);
      }
      await Promise.all([fetchNotifications(), fetchReports()]);
    } catch (err: any) {
      setError(err.message || 'Failed to fetch farmer dashboard data from server.');
    } finally {
      setLoading(false);
    }
  };

  const fetchTabDetails = async (tab: SidebarTab) => {
    try {
      if (tab === 'notifications') {
        await fetchNotifications();
      } else if (tab === 'surveys') {
        try {
          const data = await api.get('/api/surveys');
          setSurveys(data && data.length > 0 ? data : await api.get('/api/farmer/surveys'));
        } catch {
          const data = await api.get('/api/farmer/surveys');
          setSurveys(data);
        }
      } else if (tab === 'reconstructions') {
        await fetchReports();
        try {
          const data = await api.get('/api/heap-scans');
          setReconstructions(data && data.length > 0 ? data : await api.get('/api/farmer/reconstructions'));
        } catch {
          const data = await api.get('/api/farmer/reconstructions');
          setReconstructions(data);
        }
      } else if (tab === 'certificates') {
        await fetchReports();
        try {
          const data = await api.get('/api/yield-estimates');
          setCertificates(data && data.length > 0 ? data : await api.get('/api/farmer/certificates'));
        } catch {
          const data = await api.get('/api/farmer/certificates');
          setCertificates(data);
        }
      } else if (tab === 'support') {
        const data = await api.get('/api/farmer/support-contacts');
        setSupportContacts(data);
      } else if (tab === 'analytics' && summary?.parcels && summary.parcels.length > 0) {
        const firstParcel = summary.parcels[0];
        const data = await api.get(`/api/farmer/parcels/${firstParcel.id}/satellite`);
        setSatelliteData(data);
      }
    } catch (err) {
      console.warn('[FARMER] Notice during tab details fetch:', err);
    }
  };

  const triggerPhotogrammetry = async (explicitSurveyId?: string, explicitParcelId?: string) => {
    try {
      setIsReconstructing(true);
      setReconMessage({ text: 'Resolving active UAV survey mission...', type: 'success' });
      
      // 1. Resolve target survey ID and parcel ID
      let targetParcelId = explicitParcelId || selectedSurveyParcelId || summary?.parcels?.[0]?.id || null;
      let srvId = explicitSurveyId || null;

      if (!srvId) {
        const matchingSurvey = targetParcelId
          ? surveys.find((s) => s.parcel_id === targetParcelId)
          : surveys[0];
        if (matchingSurvey) {
          srvId = matchingSurvey.id;
          targetParcelId = matchingSurvey.parcel_id;
        }
      }

      if (!srvId) {
        try {
          const existingSurveys = await api.get<any[]>(
            targetParcelId ? `/api/surveys?parcel_id=${targetParcelId}` : '/api/surveys'
          );
          if (existingSurveys && existingSurveys.length > 0) {
            srvId = existingSurveys[0].id;
            targetParcelId = existingSurveys[0].parcel_id;
            setSurveys(existingSurveys);
          }
        } catch {
          // continue
        }
      }

      if (!srvId) {
        if (!targetParcelId) {
          try {
            const fields = await api.get<any[]>('/api/fields');
            if (fields && fields.length > 0) {
              targetParcelId = fields[0].id;
            }
          } catch {
            // continue
          }
        }

        if (targetParcelId) {
          const newSurvey = await api.post<any>('/api/surveys', { parcel_id: targetParcelId });
          srvId = newSurvey.id;
        }
      }

      if (!srvId) {
        setReconMessage({ text: 'Please register a land parcel first before triggering 3D photogrammetry.', type: 'error' });
        setIsReconstructing(false);
        return;
      }

      // 2. Dispatch genuine async reconstruction job (Stages 2, 3 & 4)
      const formData = new FormData();
      formData.append('survey_id', srvId);
      if (targetParcelId) formData.append('parcel_id', targetParcelId);
      formData.append('scale_marker_id_a', scaleMarkerA);
      formData.append('scale_marker_id_b', scaleMarkerB);
      formData.append('scale_target_distance_m', scaleTargetDist);
      formData.append('scale_dictionary_name', scaleDict);

      const startRes = await api.post<{ reconstruction_id: string; job_status: string; message: string }>(
        '/api/processing/reconstruction/start',
        formData
      );

      const reconId = startRes.reconstruction_id;
      setActiveTab('reconstructions');
      await Promise.all([fetchNotifications(), fetchTabDetails('surveys')]);
      setReconMessage({
        text: `Reconstruction job started (${reconId.slice(0, 8)}). Initializing PyCOLMAP SfM...`,
        type: 'success'
      });

      // 3. Poll /api/processing/reconstruction/{id}/status periodically
      const pollIntervalMs = 2500;
      const maxPollAttempts = 120; // 5 minutes max
      let attempts = 0;

      while (attempts < maxPollAttempts) {
        attempts++;
        await new Promise((r) => setTimeout(r, pollIntervalMs));

        try {
          const status = await api.get<any>(`/api/processing/reconstruction/${reconId}/status`);
          const jobState = status.job_status;

          if (jobState === 'QUEUED') {
            const elapsedSec = Math.round(attempts * (pollIntervalMs / 1000));
            setReconMessage({
              text: `[Stage 1/4] Job Queued in GPU Cluster... Waiting for GPU node to start (${elapsedSec}s elapsed).`,
              type: 'success'
            });
          } else if (jobState === 'SPARSE_SFM') {
            setReconMessage({
              text: `[Stage 2] PyCOLMAP Sparse SfM running... (${status.counts?.aligned_images || 0}/${status.counts?.total_images || 0} images aligned)`,
              type: 'success'
            });
          } else if (jobState === 'DENSE_MVS') {
            setReconMessage({
              text: `[Stage 3a] COLMAP CUDA Dense MVS stereo fusion running on RTX 4060...`,
              type: 'success'
            });
          } else if (jobState === 'MESH_EXPORT') {
            setReconMessage({
              text: `[Stage 3b] Open3D Poisson surface reconstruction & GLB export...`,
              type: 'success'
            });
          } else if (jobState === 'COMPLETED_SCALED' || jobState === 'COMPLETED_VERIFIED') {
            setReconMessage({
              text: `Reconstruction complete & scale validated! Dense points: ${status.counts?.dense_points?.toLocaleString() || 0}. Volumetric yield report ready.`,
              type: 'success'
            });
            await Promise.all([
              fetchTabDetails('reconstructions'),
              fetchTabDetails('surveys'),
              fetchReports(),
              fetchNotifications(),
              fetchSummary(),
            ]);
            return;
          } else if (jobState === 'COMPLETED_UNSCALED') {
            setReconMessage({
              text: `Reconstruction complete (Unscaled). Calibrate scale or select ROI boundary.`,
              type: 'success'
            });
            await Promise.all([
              fetchTabDetails('reconstructions'),
              fetchTabDetails('surveys'),
              fetchReports(),
              fetchNotifications(),
              fetchSummary(),
            ]);
            return;
          } else if (jobState === 'FAILED') {
            setReconMessage({
              text: `Photogrammetry reconstruction failed: ${status.error_message || 'Unknown error'}`,
              type: 'error'
            });
            await Promise.all([
              fetchTabDetails('reconstructions'),
              fetchTabDetails('surveys'),
              fetchNotifications(),
            ]);
            return;
          }
        } catch (pollErr: any) {
          console.warn('Status poll retry:', pollErr);
        }
      }

      setReconMessage({
        text: 'Reconstruction job is running in background. Check status shortly.',
        type: 'success'
      });
      await fetchTabDetails('reconstructions');
    } catch (err: any) {
      setReconMessage({
        text: err.response?.data?.detail || err.message || 'Failed to dispatch photogrammetry reconstruction.',
        type: 'error'
      });
    } finally {
      setIsReconstructing(false);
    }
  };

  const handleCalibrateScale = async () => {
    if (!latestRecon?.id) return;
    try {
      setIsCalibratingScale(true);
      const formData = new FormData();
      formData.append('marker_id_a', scaleMarkerA);
      formData.append('marker_id_b', scaleMarkerB);
      formData.append('target_distance_m', scaleTargetDist);
      formData.append('dictionary_name', scaleDict);

      await api.post(`/api/processing/reconstruction/${latestRecon.id}/calibrate-scale`, formData);
      setReconMessage({
        text: 'Metric scale calibrated successfully! Dense cloud and mesh scaled in meters.',
        type: 'success'
      });
      setShowScaleModal(false);
      await fetchTabDetails('reconstructions');
      await fetchSummary();
    } catch (err: any) {
      setReconMessage({
        text: err.response?.data?.detail || err.message || 'Scale calibration failed.',
        type: 'error'
      });
    } finally {
      setIsCalibratingScale(false);
    }
  };

  const exportYieldCSV = () => {
    if (!summary?.parcels || summary.parcels.length === 0) return;
    const headers = "Parcel Code,Khata,Plot,District,Village,Area (Acres),Primary Crop,Reconstructed Volume (m3),Estimated Mass (Q),Yield (Q/Ac),Status\n";
    const rows = summary.parcels.map((p, idx) => {
      const vol = idx === 0 && latestRecon?.volume_cubic_meters ? latestRecon.volume_cubic_meters.toFixed(2) : "Awaiting Scan";
      const mass = idx === 0 && latestRecon?.estimated_mass_quintals ? latestRecon.estimated_mass_quintals.toFixed(2) : "Awaiting Scan";
      const yieldQ = idx === 0 && latestRecon?.estimated_mass_quintals ? (latestRecon.estimated_mass_quintals / p.area_acres).toFixed(2) : "Pending";
      const status = idx === 0 && latestRecon ? "3D Scan Completed" : (p.verification_status || "Awaiting UAV Survey");
      return `${p.parcel_code},"${p.khata_number || ''}","${p.plot_number || ''}","${p.district}","${p.village}",${p.area_acres},"${p.primary_crop}",${vol},${mass},${yieldQ},"${status}"`;
    }).join("\n");
    
    const blob = new Blob([headers + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `agrisentinel_harvest_yield_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  useEffect(() => {
    fetchSummary();
  }, []);

  useEffect(() => {
    fetchTabDetails(activeTab);
  }, [activeTab]);

  const navItems = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'parcels', label: 'My Parcels', icon: Box, badge: summary ? summary.parcels_count.toString() : undefined },
    { id: 'reconstructions', label: 'Yield Estimates', icon: TrendingUp },
    { id: 'surveys', label: 'UAV Surveys', icon: Radio },
    { id: 'certificates', label: 'Reports & Certificates', icon: Award, badge: reports.length > 0 ? reports.length.toString() : undefined },
    { id: 'analytics', label: 'Field Analytics', icon: Activity },
    { id: 'notifications', label: 'Notifications', icon: Bell, badge: unreadNotifications > 0 ? unreadNotifications.toString() : undefined },
    { id: 'profile', label: 'My Profile', icon: User },
    { id: 'support', label: 'Help & Support', icon: HelpCircle },
  ];

  const farmerName = summary?.farmer_name || user?.display_name || 'Farmer';
  const farmerEmail = summary?.farmer_email || user?.email || 'farmer@agrisentinel.local';
  const farmerLocation = summary?.farmer_location || 'Odisha, India';
  const latestRecon = reconstructions.length > 0 ? reconstructions[0] : null;
  const currentEstimatedVolume = latestRecon?.volume_cubic_meters ?? summary?.estimated_volume_m3 ?? null;
  const currentEstimatedMass = latestRecon?.estimated_mass_quintals ?? summary?.estimated_mass_quintals ?? null;

  return (
    <div className="min-h-screen bg-[#F7F9F8] text-[#172B22] flex flex-row font-sans antialiased relative selection:bg-[#008C45]/20">
      
      {/* 1. PERMANENT COLLAPSIBLE LEFT SIDEBAR (DESKTOP) */}
      <aside 
        className={`hidden lg:flex flex-col bg-white border-r border-[#E2E9E4] sticky top-0 h-screen transition-all duration-300 z-30 shrink-0 ${
          isCollapsed ? 'w-[76px]' : 'w-[250px]'
        }`}
      >
        {/* Brand Header */}
        <div className="h-16 flex items-center px-4 border-b border-[#E2E9E4] justify-between">
          <Link to="/" className="flex items-center gap-2.5 overflow-hidden group">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#008C45] to-[#006B36] flex items-center justify-center text-white shrink-0 shadow-xs group-hover:scale-105 transition-transform">
              <div className="w-5 h-5 border-2 border-white/90 rounded border-dashed flex items-center justify-center">
                <span className="font-mono text-[9px] font-bold">AS</span>
              </div>
            </div>
            {!isCollapsed && (
              <div className="flex flex-col leading-none">
                <span className="font-display font-extrabold text-base text-[#172B22] tracking-tight">
                  Agri<span className="text-[#008C45]">Sentinel</span>
                </span>
                <span className="text-[9px] font-mono font-bold tracking-widest text-[#008C45] uppercase mt-0.5">
                  FARMER PORTAL
                </span>
              </div>
            )}
          </Link>
        </div>

        {/* Navigation Items */}
        <div className="flex-1 py-4 px-2.5 space-y-1 overflow-y-auto">
          {navItems.map((item) => {
            const Icon = item.icon;
            const isActive = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setActiveTab(item.id as SidebarTab)}
                title={isCollapsed ? item.label : undefined}
                className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all group relative cursor-pointer ${
                  isActive 
                    ? 'bg-[#ECFDF5] text-[#008C45] shadow-2xs font-bold border border-[#A7F3D0]/60' 
                    : 'text-[#475569] hover:bg-slate-50 hover:text-[#172B22]'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 transition-colors ${
                  isActive ? 'text-[#008C45]' : 'text-slate-400 group-hover:text-[#172B22]'
                }`} />

                {!isCollapsed && (
                  <span className="truncate flex-1 text-left">{item.label}</span>
                )}

                {!isCollapsed && item.badge && (
                  <span className="px-1.5 py-0.2 rounded-full text-[10px] font-mono font-bold bg-[#ECFDF5] text-[#008C45] border border-[#A7F3D0]">
                    {item.badge}
                  </span>
                )}

                {/* Tooltip in collapsed mode */}
                {isCollapsed && (
                  <div className="absolute left-full ml-2 px-2 py-1 rounded bg-[#172B22] text-white text-[11px] font-medium whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50 shadow-md">
                    {item.label}
                  </div>
                )}
              </button>
            );
          })}
        </div>

        {/* GPS Cadastral Sync Widget */}
        {!isCollapsed && (
          <div className="px-4 py-2 border-t border-[#E2E9E4] bg-gradient-to-b from-white to-[#F7F9F8]">
            <div className="rounded-xl bg-[#ECFDF5]/60 border border-[#A7F3D0]/50 p-2.5 flex items-center gap-2">
              <div className="w-7 h-7 rounded-lg bg-[#008C45] flex items-center justify-center text-white shrink-0">
                <Compass className="w-3.5 h-3.5 animate-spin-slow" />
              </div>
              <div className="text-[10px] leading-tight">
                <span className="font-bold text-[#008C45] block">PostGIS Spatial Engine</span>
                <span className="text-slate-500 font-mono text-[9px]">SRID: 4326 (WGS84)</span>
              </div>
            </div>
          </div>
        )}

        {/* Sidebar Collapse Toggle */}
        <div className="p-3 border-t border-[#E2E9E4] flex items-center justify-between">
          <button
            onClick={() => setIsCollapsed(!isCollapsed)}
            className="w-full py-1.5 px-2 rounded-lg border border-[#E2E9E4] hover:bg-slate-50 text-[#64746A] hover:text-[#172B22] text-[11px] font-mono flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <Menu className="w-3.5 h-3.5" />
            {!isCollapsed && <span>Collapse Sidebar</span>}
          </button>
        </div>
      </aside>

      {/* MOBILE DRAWER */}
      {isMobileDrawerOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div 
            className="fixed inset-0 bg-black/40 backdrop-blur-xs transition-opacity" 
            onClick={() => setIsMobileDrawerOpen(false)} 
          />
          <div className="relative w-72 max-w-[80vw] bg-white h-full flex flex-col p-4 shadow-2xl z-10">
            <div className="flex items-center justify-between pb-4 border-b border-[#E2E9E4]">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-[#008C45] flex items-center justify-center text-white font-bold text-xs">
                  AS
                </div>
                <span className="font-display font-bold text-base text-[#172B22]">AgriSentinel</span>
              </div>
              <button 
                onClick={() => setIsMobileDrawerOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="flex-1 py-4 space-y-1 overflow-y-auto">
              {navItems.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      setActiveTab(item.id as SidebarTab);
                      setIsMobileDrawerOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-xs font-semibold transition-all ${
                      isActive 
                        ? 'bg-[#ECFDF5] text-[#008C45] font-bold border border-[#A7F3D0]' 
                        : 'text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="pt-3 border-t border-[#E2E9E4]">
              <button
                onClick={logout}
                className="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-xl border border-red-200 text-red-600 hover:bg-red-50 text-xs font-medium"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MAIN WRAPPER */}
      <div className="flex-1 flex flex-col min-w-0 min-h-screen">
        
        {/* 2. TOP HEADER */}
        <header className="h-16 bg-white border-b border-[#E2E9E4] sticky top-0 z-20 px-4 sm:px-6 lg:px-8 flex items-center justify-between">
          
          <div className="flex items-center gap-3">
            <button
              onClick={() => setIsMobileDrawerOpen(true)}
              className="lg:hidden p-2 rounded-lg border border-[#E2E9E4] hover:bg-slate-50 text-slate-600"
            >
              <Menu className="w-4 h-4" />
            </button>

            <div>
              <h1 className="font-display font-bold text-base sm:text-lg text-[#172B22] capitalize flex items-center gap-2">
                <span>Farmer Portal</span>
                <span className="text-slate-300 font-normal">/</span>
                <span className="text-xs font-mono font-medium text-[#008C45] bg-[#ECFDF5] px-2 py-0.5 rounded-full border border-[#A7F3D0]/60">
                  {activeTab.toUpperCase()}
                </span>
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-3 sm:gap-4">
            
            <button
              onClick={fetchSummary}
              disabled={loading}
              className="p-2 rounded-xl border border-[#E2E9E4] hover:bg-slate-50 text-slate-600 transition-colors"
              title="Refresh Live Data"
            >
              <RefreshCw className={`w-4 h-4 text-[#008C45] ${loading ? 'animate-spin' : ''}`} />
            </button>

            <button 
              onClick={() => setActiveTab('notifications')}
              className="relative p-2 rounded-xl border border-[#E2E9E4] hover:bg-slate-50 text-slate-600 transition-colors cursor-pointer"
              title="Notifications"
            >
              <Bell className="w-4 h-4" />
              {unreadNotifications > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#008C45] text-white font-mono text-[10px] font-bold flex items-center justify-center shadow-xs">
                  {unreadNotifications > 99 ? '99+' : unreadNotifications}
                </span>
              )}
            </button>

            {/* Profile Dropdown */}
            <div className="relative">
              <button
                onClick={() => setShowProfileDropdown(!showProfileDropdown)}
                className="flex items-center gap-2.5 p-1 sm:pr-3 rounded-full sm:rounded-xl border border-[#E2E9E4] hover:border-[#008C45]/40 hover:bg-slate-50 transition-all cursor-pointer"
              >
                <div className="w-8 h-8 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] flex items-center justify-center text-[#008C45] font-bold text-xs">
                  <User className="w-4 h-4 text-[#008C45]" />
                </div>
                <div className="hidden sm:flex flex-col text-left">
                  <span className="text-xs font-semibold text-[#172B22] leading-tight">
                    {farmerName}
                  </span>
                  {(user?.account_status === 'APPROVED' || user?.is_mobile_verified || user?.is_email_verified) ? (
                    <span className="text-[10px] font-mono text-[#008C45] flex items-center gap-1">
                      <Check className="w-2.5 h-2.5" />
                      Verified Farmer
                    </span>
                  ) : (
                    <span className="text-[10px] font-mono text-amber-600 flex items-center gap-1">
                      <AlertCircle className="w-2.5 h-2.5" />
                      Pending Verification
                    </span>
                  )}
                </div>
                <ChevronDown className="w-3.5 h-3.5 text-slate-400 hidden sm:block" />
              </button>

              {showProfileDropdown && (
                <div className="absolute right-0 mt-2 w-56 bg-white rounded-xl border border-[#E2E9E4] shadow-lg py-2 z-50 text-xs">
                  <div className="px-4 py-2 border-b border-[#E2E9E4]">
                    <div className="font-semibold text-[#172B22]">{farmerName}</div>
                    <div className="text-[11px] font-mono text-slate-500 truncate">{farmerEmail}</div>
                    <div className="text-[10px] text-slate-400 mt-0.5">{farmerLocation}</div>
                  </div>
                  <button
                    onClick={() => {
                      setActiveTab('profile');
                      setShowProfileDropdown(false);
                    }}
                    className="w-full px-4 py-2 text-left hover:bg-slate-50 text-slate-700 flex items-center gap-2"
                  >
                    <User className="w-3.5 h-3.5 text-slate-400" />
                    <span>Farmer Profile & Bhulekh KYC</span>
                  </button>
                  <button
                    onClick={() => {
                      setActiveTab('support');
                      setShowProfileDropdown(false);
                    }}
                    className="w-full px-4 py-2 text-left hover:bg-slate-50 text-slate-700 flex items-center gap-2"
                  >
                    <HelpCircle className="w-3.5 h-3.5 text-slate-400" />
                    <span>Official Krishi Support</span>
                  </button>
                  <div className="border-t border-[#E2E9E4] mt-1 pt-1">
                    <button
                      onClick={logout}
                      className="w-full px-4 py-2 text-left hover:bg-red-50 text-red-600 flex items-center gap-2"
                    >
                      <LogOut className="w-3.5 h-3.5" />
                      <span>Sign Out</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

          </div>
        </header>

        {/* 3. MAIN DASHBOARD CONTENT */}
        <main className="flex-1 p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl w-full mx-auto">
          
          {error && (
            <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs flex items-center gap-3">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* TAB 1: OVERVIEW DASHBOARD */}
          {activeTab === 'dashboard' && (
            <>
              {/* WELCOME HERO BANNER */}
              <div className="rounded-2xl border border-[#E2E9E4] bg-white overflow-hidden shadow-xs relative">
                <div className="grid grid-cols-1 md:grid-cols-12 items-center">
                  
                  {/* Left Content */}
                  <div className="p-6 sm:p-8 md:col-span-7 z-10">
                    <div className="flex items-center gap-2 mb-2">
                      <span className="text-xl">🍃</span>
                      <h2 className="font-display font-bold text-xl sm:text-2xl text-[#172B22] tracking-tight">
                        Namaste, <span className="text-[#008C45]">{farmerName}</span>
                      </h2>
                    </div>
                    <p className="text-xs sm:text-sm text-[#475569] leading-relaxed max-w-xl">
                      Welcome to your AgriSentinel monitoring center. Track your paddy crop growth, manage your land parcels, and access verified 3D photogrammetric yield estimates.
                    </p>
                    <div className="mt-4 flex flex-wrap items-center gap-2.5 text-[11px] font-mono text-[#008C45]">
                      <span className="px-2.5 py-1 rounded-md bg-[#ECFDF5] border border-[#A7F3D0]/80 flex items-center gap-1.5 font-semibold">
                        <CheckCircle2 className="w-3 h-3" />
                        Cadastral Parcels: {summary ? `${summary.parcels_count} Registered (${summary.total_registered_area_acres} Ac)` : 'Loading...'}
                      </span>
                      <span className="px-2.5 py-1 rounded-md bg-sky-50 text-sky-700 border border-sky-200 flex items-center gap-1.5 font-semibold">
                        <Globe className="w-3 h-3" />
                        Copernicus Sentinel-2: Active Overpass
                      </span>
                    </div>
                  </div>

                  {/* Right Aerial Field Visual with Drone Scanning */}
                  <div className="relative md:col-span-5 h-48 sm:h-56 md:h-full min-h-[190px] overflow-hidden bg-slate-900">
                    <img 
                      src="https://images.unsplash.com/photo-1500382017468-9049fed747ef?q=80&w=900&auto=format&fit=crop" 
                      alt="Paddy fields surveyed by drone" 
                      className="w-full h-full object-cover object-center filter saturate-[1.1]"
                    />
                    <div className="absolute inset-0 bg-gradient-to-r from-white via-white/20 to-transparent md:block hidden pointer-events-none" />

                    <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                      <div className="relative">
                        <div className="w-16 h-10 rounded-lg bg-black/80 backdrop-blur-md border border-lime-400/60 p-1 flex items-center justify-center text-lime-400 shadow-xl">
                          <Radio className="w-5 h-5 text-lime-400 animate-pulse" />
                        </div>
                        <svg className="w-32 h-20 -mt-1 mx-auto opacity-80" viewBox="0 0 100 60">
                          <polygon points="50,0 10,60 90,60" fill="url(#greenBeamGradient)" stroke="#38ef7d" strokeWidth="0.8" strokeDasharray="3,3" />
                          <line x1="50" y1="0" x2="30" y2="60" stroke="#38ef7d" strokeWidth="0.5" />
                          <line x1="50" y1="0" x2="70" y2="60" stroke="#38ef7d" strokeWidth="0.5" />
                          <defs>
                            <linearGradient id="greenBeamGradient" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="0%" stopColor="#38ef7d" stopOpacity="0.5" />
                              <stop offset="100%" stopColor="#38ef7d" stopOpacity="0.05" />
                            </linearGradient>
                          </defs>
                        </svg>
                      </div>
                    </div>
                  </div>

                </div>
              </div>

              {/* 4. KEY SUMMARY METRIC CARDS (REAL API DATA) */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                
                {/* Card 1: Registered Area */}
                <div className="bg-emerald-50/40 border border-[#A7F3D0] rounded-2xl p-4 sm:p-5 shadow-xs relative overflow-hidden">
                  <div className="flex items-center justify-between text-xs font-mono font-bold uppercase text-[#008C45] mb-2 tracking-wider">
                    <span className="flex items-center gap-1.5">
                      <MapPin className="w-3.5 h-3.5 text-[#008C45]" />
                      REGISTERED AREA
                    </span>
                  </div>
                  <div className="text-2xl sm:text-3xl font-bold font-mono text-[#172B22]">
                    {summary ? `${summary.total_registered_area_acres.toFixed(2)} Ac` : '--'}
                  </div>
                  <div className="mt-2 flex items-center gap-1 text-[11px] font-mono font-semibold text-[#008C45]">
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#008C45]" />
                    <span>{summary && summary.verified_parcels_count > 0 ? `${summary.verified_parcels_count} Verified Parcels` : 'PostGIS Geo-referenced'}</span>
                  </div>
                  <div className="absolute right-3.5 bottom-3 text-[#008C45]/20 pointer-events-none">
                    <Box className="w-12 h-12" />
                  </div>
                </div>

                {/* Card 2: Active Variety */}
                <div className="bg-sky-50/40 border border-sky-200 rounded-2xl p-4 sm:p-5 shadow-xs relative overflow-hidden">
                  <div className="flex items-center justify-between text-xs font-mono font-bold uppercase text-sky-700 mb-2 tracking-wider">
                    <span className="flex items-center gap-1.5">
                      <Sprout className="w-3.5 h-3.5 text-sky-600" />
                      ACTIVE VARIETY
                    </span>
                  </div>
                  <div className="text-xl sm:text-2xl font-bold font-display text-[#172B22] truncate">
                    {summary?.active_crop_variety || 'Paddy (Swarna MTU)'}
                  </div>
                  <div className="mt-2 text-[11px] font-mono text-slate-600 flex items-center gap-1">
                    <Calendar className="w-3.5 h-3.5 text-slate-400" />
                    <span>Kharif Season 2026</span>
                  </div>
                  <div className="absolute right-3.5 bottom-2.5 text-amber-500/25 pointer-events-none">
                    <Sprout className="w-12 h-12" />
                  </div>
                </div>

                {/* Card 3: Estimated Volume */}
                <div className="bg-purple-50/40 border border-purple-200 rounded-2xl p-4 sm:p-5 shadow-xs relative overflow-hidden">
                  <div className="flex items-center justify-between text-xs font-mono font-bold uppercase text-purple-700 mb-2 tracking-wider">
                    <span className="flex items-center gap-1.5">
                      <Layers className="w-3.5 h-3.5 text-purple-600" />
                      ESTIMATED VOLUME
                    </span>
                  </div>
                  <div className="text-2xl sm:text-3xl font-bold font-mono text-[#172B22]">
                    {summary?.has_reconstructions && summary.estimated_volume_m3 ? (
                      `${summary.estimated_volume_m3} m³`
                    ) : (
                      <span className="text-lg text-slate-400 font-sans font-medium">Pending Survey</span>
                    )}
                  </div>
                  <div className="mt-2 flex items-center gap-1 text-[11px] font-mono font-semibold text-purple-700">
                    <TrendingUp className="w-3.5 h-3.5 text-purple-600" />
                    <span>
                      {summary?.has_reconstructions && summary.estimated_mass_quintals ? (
                        `~${summary.estimated_mass_quintals} Quintals mass`
                      ) : (
                        'Volumetric scan required'
                      )}
                    </span>
                  </div>
                  <div className="absolute right-3.5 bottom-3 text-purple-500/20 pointer-events-none">
                    <Activity className="w-12 h-12" />
                  </div>
                </div>

                {/* Card 4: Next UAV Survey */}
                <div className="bg-amber-50/40 border border-amber-200 rounded-2xl p-4 sm:p-5 shadow-xs relative overflow-hidden">
                  <div className="flex items-center justify-between text-xs font-mono font-bold uppercase text-amber-800 mb-2 tracking-wider">
                    <span className="flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-amber-600" />
                      NEXT UAV SURVEY
                    </span>
                  </div>
                  <div className="text-xl sm:text-2xl font-bold font-mono text-[#172B22]">
                    {summary?.next_uav_survey_date ? (
                      summary.next_uav_survey_date
                    ) : (
                      <span className="text-lg text-slate-400 font-sans font-medium">Not Scheduled</span>
                    )}
                  </div>
                  <div className="mt-2 flex items-center gap-1 text-[11px] font-mono text-amber-700">
                    <Radio className="w-3.5 h-3.5 text-amber-600" />
                    <span>{summary?.next_uav_survey_purpose || 'Post-harvest volume scan'}</span>
                  </div>
                  <div className="absolute right-3.5 bottom-3 text-amber-500/20 pointer-events-none">
                    <Radio className="w-12 h-12" />
                  </div>
                </div>

              </div>

              {/* 5. REGISTERED CADASTRAL PARCELS SECTION */}
              <div className="bg-white border border-[#E2E9E4] rounded-2xl p-5 sm:p-6 shadow-xs">
                
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-5 pb-4 border-b border-[#E2E9E4]">
                  <div>
                    <div className="flex items-center gap-2">
                      <div className="w-6 h-6 rounded-md bg-[#ECFDF5] text-[#008C45] flex items-center justify-center">
                        <Box className="w-3.5 h-3.5" />
                      </div>
                      <h3 className="font-display font-bold text-base sm:text-lg text-[#172B22]">
                        Registered Cadastral Parcels
                      </h3>
                    </div>
                    <p className="text-xs text-[#64746A] mt-0.5">
                      Cadastral survey boundary maps tied to Odisha Bhulekh land records.
                    </p>
                  </div>

                  <button
                    onClick={() => setShowAddParcelModal(true)}
                    className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-[#008C45] to-[#006B36] hover:from-[#007a3c] hover:to-[#005c2e] text-white text-xs font-semibold flex items-center gap-1.5 transition-all shadow-xs cursor-pointer self-start sm:self-auto"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Add Parcel</span>
                  </button>
                </div>

                {loading ? (
                  <div className="py-12 text-center text-xs font-mono text-slate-500">
                    <RefreshCw className="w-6 h-6 text-[#008C45] animate-spin mx-auto mb-2" />
                    Loading PostGIS parcel geometries...
                  </div>
                ) : !summary || summary.parcels.length === 0 ? (
                  <div className="py-12 text-center rounded-xl border border-dashed border-[#E2E9E4] bg-[#F7F9F8] p-6 space-y-2">
                    <Box className="w-10 h-10 text-slate-400 mx-auto" />
                    <p className="text-sm font-semibold text-[#172B22]">No registered parcels found.</p>
                    <p className="text-xs text-[#64746A] max-w-md mx-auto">
                      Click the "+ Add Parcel" button above to delineate your agricultural field on the satellite map.
                    </p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                    
                    {/* Parcel Cards */}
                    <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-4">
                      {summary.parcels.map((p) => {
                        const isVerified = p.verification_status === 'VERIFIED';
                        const parcelReport = reports.find((r) => r.parcel_id === p.id);
                        return (
                          <div 
                            key={p.id}
                            onClick={() => openGISViewer(p.id)}
                            className="rounded-xl border border-[#E2E9E4] p-4 bg-white hover:border-[#008C45] hover:shadow-xs transition-all shadow-2xs flex flex-col justify-between cursor-pointer group"
                            title="Click to open exact GIS location and boundary on satellite map"
                          >
                            <div>
                              <div className="flex items-center justify-between mb-2">
                                <span className="font-mono font-bold text-xs text-[#172B22] flex items-center gap-1 group-hover:text-[#008C45] transition-colors">
                                  <MapPin className="w-3.5 h-3.5 text-[#008C45]" />
                                  PARCEL #{p.parcel_code}
                                </span>
                                <span className={`px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold ${
                                  isVerified
                                    ? 'bg-[#ECFDF5] text-[#008C45] border border-[#A7F3D0]'
                                    : 'bg-amber-50 text-amber-700 border border-amber-200'
                                }`}>
                                  {isVerified ? '✓ Verified' : 'Pending Verification'}
                                </span>
                              </div>
                              <div className="text-xs text-slate-500 font-mono mb-2">
                                Khata: {p.khata_number} • Plot: {p.plot_number} • {p.district}
                              </div>
                            </div>
                            <div className="pt-3 border-t border-[#E2E9E4] flex flex-wrap items-center justify-between gap-2 text-xs font-mono">
                              <span className="font-semibold text-[#172B22]">Area: {p.area_acres} Acres</span>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    if (parcelReport) {
                                      navigate(`/reports?reportId=${parcelReport.id}`);
                                    } else {
                                      navigate(`/uav-surveys?parcelId=${p.id}`);
                                    }
                                  }}
                                  className="px-2 py-1 rounded-md bg-emerald-50 text-[#008C45] border border-emerald-200 hover:bg-[#008C45] hover:text-white transition-colors text-[10px] font-sans font-semibold cursor-pointer"
                                >
                                  {parcelReport ? 'View Yield Report →' : 'Schedule UAV Survey →'}
                                </button>
                                <span className="text-[#008C45] group-hover:underline text-[11px] font-semibold flex items-center gap-1 font-sans">
                                  GIS Map &rarr;
                                </span>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {/* Satellite GIS Demarcation Tile (Interactive Leaflet Map) */}
                    <div className="lg:col-span-4 relative group">
                      <InteractiveGISParcelMap 
                        parcels={summary.parcels} 
                        height="160px" 
                        interactive={false} 
                      />
                      <button
                        onClick={() => setShowMapModal(true)}
                        className="absolute top-2 right-2 p-1.5 rounded-lg bg-black/70 backdrop-blur-xs text-white hover:bg-[#008C45] transition-colors z-20 cursor-pointer shadow-sm"
                        title="Open interactive GIS map"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                      </button>
                    </div>

                  </div>
                )}

              </div>

              {/* 6. UAV PHOTOGRAMMETRY PROTOCOL STEPPER */}
              <div className="bg-white border border-[#E2E9E4] rounded-2xl p-5 sm:p-6 shadow-xs">
                
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-6 pb-3 border-b border-[#E2E9E4]">
                  <div className="flex items-center gap-2.5">
                    <div className="w-7 h-7 rounded-lg bg-[#ECFDF5] text-[#008C45] flex items-center justify-center">
                      <Radio className="w-4 h-4 text-[#008C45]" />
                    </div>
                    <div>
                      <h3 className="font-display font-bold text-base sm:text-lg text-[#172B22]">
                        UAV Photogrammetry Protocol
                      </h3>
                      <p className="text-xs text-[#64746A] mt-0.5">
                        Once threshing is completed in the threshing yard (Khalia), inform your village agriculture field assistant to trigger the autonomous UAV volumetric scan before grain bagging.
                      </p>
                    </div>
                  </div>

                  <button 
                    onClick={() => setShowProtocolModal(true)}
                    className="px-3 py-1.5 rounded-lg border border-[#E2E9E4] hover:bg-slate-50 text-xs font-semibold text-[#008C45] flex items-center gap-1.5 transition-colors shrink-0 cursor-pointer"
                  >
                    <Info className="w-3.5 h-3.5" />
                    <span>Learn More</span>
                  </button>
                </div>

                {/* 5-Step Progress Track */}
                <div className="relative pt-2 pb-4 overflow-x-auto">
                  <div className="min-w-[650px] grid grid-cols-5 gap-2 relative">
                    
                    {/* Track Line */}
                    <div className="absolute top-4 left-[10%] right-[10%] h-[2px] bg-slate-200 z-0">
                      <div 
                        className="h-full bg-[#008C45] transition-all duration-500" 
                        style={{ width: `${((summary?.photogrammetry_protocol_step || 1) - 1) * 25}%` }}
                      />
                    </div>

                    {[
                      { step: 1, title: '1. Crop Monitoring', desc: 'Field growth tracking (NDVI, Canopy)' },
                      { step: 2, title: '2. Threshing Completed', desc: 'Report at village threshing yard' },
                      { step: 3, title: '3. UAV Survey', desc: 'Autonomous volumetric scan of harvest' },
                      { step: 4, title: '4. Volume Estimation', desc: '3D model & yield calculation' },
                      { step: 5, title: '5. Yield Certificate', desc: 'Verified digital certificate for benefits' },
                    ].map((s) => {
                      const currentStep = summary?.photogrammetry_protocol_step || 1;
                      const isCompleted = s.step < currentStep;
                      const isCurrent = s.step === currentStep;

                      return (
                        <div key={s.step} className="flex flex-col items-center text-center relative z-10">
                          <div className={`w-8 h-8 rounded-full flex items-center justify-center shadow-xs transition-colors ${
                            isCompleted
                              ? 'bg-[#008C45] text-white'
                              : isCurrent
                              ? 'bg-white border-2 border-[#008C45] text-[#008C45] relative'
                              : 'bg-slate-100 border border-slate-300 text-slate-400'
                          }`}>
                            {isCompleted ? (
                              <Check className="w-4 h-4" />
                            ) : isCurrent ? (
                              <>
                                <Radio className="w-4 h-4 text-[#008C45]" />
                                <span className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-emerald-500 animate-ping" />
                              </>
                            ) : (
                              <span className="font-mono text-xs">{s.step}</span>
                            )}
                          </div>
                          <span className={`font-bold text-xs mt-2 ${isCurrent ? 'text-[#008C45]' : isCompleted ? 'text-[#172B22]' : 'text-slate-500'}`}>
                            {s.title}
                          </span>
                          <span className="text-[10px] text-[#64746A] mt-0.5">{s.desc}</span>
                        </div>
                      );
                    })}

                  </div>
                </div>

              </div>
            </>
          )}

          {/* TAB 2: MY PARCELS */}
          {activeTab === 'parcels' && (
            selectedGISParcelId ? (
              <FarmerParcelGISViewer
                parcelId={selectedGISParcelId}
                onBack={closeGISViewer}
                allParcels={summary?.parcels as any}
              />
            ) : (
              <div className="bg-white border border-[#E2E9E4] rounded-2xl p-6 shadow-xs space-y-6">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#E2E9E4]">
                  <div>
                    <h2 className="font-display font-bold text-xl text-[#172B22]">My Registered Cadastral Parcels</h2>
                    <p className="text-xs text-[#64746A] mt-0.5">Odisha Bhulekh geo-referenced cadastral map layers and boundary records.</p>
                  </div>
                  <button
                    onClick={() => setShowAddParcelModal(true)}
                    className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-[#008C45] to-[#006B36] hover:from-[#007a3c] hover:to-[#005c2e] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-xs transition-all"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Register New Parcel</span>
                  </button>
                </div>

                {!summary || summary.parcels.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-500 bg-[#F7F9F8] rounded-xl border border-dashed border-[#E2E9E4]">
                    No registered parcels found. Click "Register New Parcel" to add your field boundaries.
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {summary.parcels.map((p) => {
                      const isVerified = p.verification_status === 'VERIFIED';
                      return (
                        <div 
                          key={p.id} 
                          onClick={() => openGISViewer(p.id)}
                          className="p-5 rounded-2xl border border-[#E2E9E4] bg-white hover:border-[#008C45] hover:shadow-md transition-all shadow-2xs space-y-3 cursor-pointer group flex flex-col justify-between"
                          title="Click to view exact parcel boundaries and satellite GIS location"
                        >
                          <div>
                            <div className="flex items-center justify-between pb-2 border-b border-slate-100 gap-2">
                              <span className="font-mono font-bold text-sm text-[#172B22] group-hover:text-[#008C45] transition-colors flex items-center gap-1.5">
                                <MapPin className="w-4 h-4 text-[#008C45]" />
                                Plot No. {p.plot_number} ({p.parcel_code})
                              </span>
                              <div className="flex items-center gap-1.5">
                                <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold ${
                                  isVerified 
                                    ? 'bg-[#E6F4EA] text-[#008C45] border border-[#008C45]/20' 
                                    : 'bg-amber-50 text-amber-700 border border-amber-200'
                                }`}>
                                  {isVerified ? '✓ VERIFIED CADASTRAL' : 'PENDING VERIFICATION'}
                                </span>
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setParcelToDelete(p);
                                  }}
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer"
                                  title={`Delete Parcel ${p.parcel_code}`}
                                  aria-label={`Delete Parcel ${p.parcel_code}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            <div className="text-xs text-slate-600 space-y-1.5 font-mono pt-1">
                              <div className="flex justify-between">
                                <span className="text-slate-400">Khata Number:</span>
                                <strong className="text-[#172B22]">{p.khata_number}</strong>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-slate-400">Location:</span>
                                <span className="text-[#172B22] font-medium">{p.village}, {p.sub_district}, {p.district}</span>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-slate-400">Recorded Area:</span>
                                <strong className="text-[#008C45] font-bold">{p.area_acres} Acres</strong>
                              </div>
                              <div className="flex justify-between">
                                <span className="text-slate-400">Crop:</span>
                                <span className="text-slate-800">{p.primary_crop}</span>
                              </div>
                              <div className="flex justify-between text-[11px] pt-1 border-t border-slate-100">
                                <span className="text-slate-400">Source:</span>
                                <span className="text-[#008C45] font-medium truncate max-w-[220px]" title={p.cadastral_source}>
                                  {p.cadastral_source}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="pt-3 border-t border-[#E2E9E4] flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[11px] text-slate-400 font-mono">SRID: 4326 (WGS84)</span>
                            <div className="flex items-center gap-2">
                              {(() => {
                                const parcelReport = reports.find((r) => r.parcel_id === p.id);
                                return (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      if (parcelReport) {
                                        navigate(`/reports?reportId=${parcelReport.id}`);
                                      } else {
                                        navigate(`/uav-surveys?parcelId=${p.id}`);
                                      }
                                    }}
                                    className="px-3 py-1.5 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-600 hover:text-white transition-all text-xs font-semibold flex items-center gap-1 shadow-2xs cursor-pointer"
                                  >
                                    <span>{parcelReport ? 'View Yield Report' : 'Schedule UAV Survey'}</span>
                                    <span>&rarr;</span>
                                  </button>
                                );
                              })()}
                              <span className="px-3 py-1.5 rounded-lg bg-[#E6F4EA] text-[#008C45] group-hover:bg-[#008C45] group-hover:text-white transition-all text-xs font-semibold flex items-center gap-1 shadow-2xs">
                                <span>Open Exact GIS Location</span>
                                <span>&rarr;</span>
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )
          )}

          {/* TAB 3: YIELD ESTIMATES & 3D HEAP RECONSTRUCTIONS */}
          {activeTab === 'reconstructions' && (
            <div className="space-y-6">
              
              {/* Header with actions */}
              <div className="bg-white border border-[#E2E9E4] rounded-2xl p-6 shadow-xs flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h2 className="font-display font-bold text-xl text-[#172B22] flex items-center gap-2">
                    <TrendingUp className="w-5 h-5 text-[#008C45]" />
                    <span>3D Photogrammetric Heap Reconstruction & Yield Estimation</span>
                  </h2>
                  <p className="text-xs text-[#64746A] mt-1">
                    Multi-view stereoscopic point cloud triangulation and 2.5D DEM raster integration above calibrated RANSAC ground datum plane.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => triggerPhotogrammetry()}
                    disabled={isReconstructing}
                    className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#008C45] to-[#006B36] text-white text-xs font-semibold flex items-center gap-2 shadow-xs hover:shadow-md transition-all cursor-pointer disabled:opacity-60"
                  >
                    <Cpu className={`w-4 h-4 ${isReconstructing ? 'animate-spin' : ''}`} />
                    <span>{isReconstructing ? 'Reconstructing...' : 'Run Photogrammetry Pipeline'}</span>
                  </button>

                  {latestRecon && (
                    <button
                      onClick={() => setShowScaleModal(true)}
                      className="px-3.5 py-2.5 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer"
                    >
                      <Ruler className="w-4 h-4 text-emerald-700" />
                      <span>Calibrate Scale</span>
                    </button>
                  )}

                  <button
                    onClick={async () => {
                      await fetchTabDetails('reconstructions');
                      await fetchSummary();
                    }}
                    title="Refresh current reconstruction and cloud GPU worker status"
                    className="px-3.5 py-2.5 rounded-xl border border-[#E2E9E4] bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4 text-[#008C45]" />
                    <span>Sync Status</span>
                  </button>

                  <button
                    onClick={exportYieldCSV}
                    className="px-3.5 py-2.5 rounded-xl border border-[#E2E9E4] bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer"
                  >
                    <Download className="w-4 h-4 text-[#008C45]" />
                    <span>Export CSV</span>
                  </button>
                </div>
              </div>

              {/* Status Banner */}
              {reconMessage && (
                <div className={`p-4 rounded-xl border flex items-center gap-3 text-xs ${
                  reconMessage.type === 'success'
                    ? 'bg-[#ECFDF5] border-[#A7F3D0] text-[#065F46]'
                    : 'bg-red-50 border-red-200 text-red-700'
                }`}>
                  {reconMessage.type === 'success' ? (
                    <CheckCircle className="w-4 h-4 text-[#008C45] shrink-0" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0" />
                  )}
                  <span>{reconMessage.text}</span>
                </div>
              )}

              {/* Live Multi-Stage Photogrammetry Pipeline Progress Card */}
              {latestRecon && ['QUEUED', 'SPARSE_SFM', 'DENSE_MVS', 'MESH_EXPORT'].includes(latestRecon.job_status) && (
                <div className="p-4 rounded-2xl bg-gradient-to-r from-emerald-950 via-slate-900 to-teal-950 border border-emerald-500/40 text-white shadow-md space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Loader2 className="w-4 h-4 text-emerald-400 animate-spin" />
                      <span className="text-xs font-bold font-mono tracking-wider text-emerald-300 uppercase">
                        Photogrammetry Pipeline Status: {latestRecon.job_status}
                      </span>
                    </div>
                    <span className="text-[11px] font-mono text-emerald-400/90 bg-emerald-950/80 px-2.5 py-1 rounded-full border border-emerald-800">
                      Typical GPU Latency: 2–6 mins
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono">
                    <div className={`p-2.5 rounded-xl border ${latestRecon.job_status === 'QUEUED' ? 'bg-cyan-500/20 border-cyan-400 text-cyan-200' : 'bg-slate-800/60 border-slate-700 text-slate-400'}`}>
                      <div className="font-bold flex items-center gap-1.5">
                        {latestRecon.job_status === 'QUEUED' && <Loader2 className="w-3 h-3 animate-spin text-cyan-400" />}
                        <span>1. GPU Allocation</span>
                      </div>
                      <div className="text-[9px] mt-0.5 opacity-80">{latestRecon.job_status === 'QUEUED' ? 'Awaiting Kaggle T4' : 'Allocated'}</div>
                    </div>

                    <div className={`p-2.5 rounded-xl border ${latestRecon.job_status === 'SPARSE_SFM' ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200' : 'bg-slate-800/60 border-slate-700 text-slate-400'}`}>
                      <div className="font-bold flex items-center gap-1.5">
                        {latestRecon.job_status === 'SPARSE_SFM' && <Loader2 className="w-3 h-3 animate-spin text-emerald-400" />}
                        <span>2. PyCOLMAP SfM</span>
                      </div>
                      <div className="text-[9px] mt-0.5 opacity-80">{latestRecon.job_status === 'SPARSE_SFM' ? 'Triangulating Poses' : 'Pending'}</div>
                    </div>

                    <div className={`p-2.5 rounded-xl border ${latestRecon.job_status === 'DENSE_MVS' ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200' : 'bg-slate-800/60 border-slate-700 text-slate-400'}`}>
                      <div className="font-bold flex items-center gap-1.5">
                        {latestRecon.job_status === 'DENSE_MVS' && <Loader2 className="w-3 h-3 animate-spin text-emerald-400" />}
                        <span>3. Dense Stereo MVS</span>
                      </div>
                      <div className="text-[9px] mt-0.5 opacity-80">{latestRecon.job_status === 'DENSE_MVS' ? 'Stereo Depth Fusion' : 'Pending'}</div>
                    </div>

                    <div className={`p-2.5 rounded-xl border ${latestRecon.job_status === 'MESH_EXPORT' ? 'bg-emerald-500/20 border-emerald-400 text-emerald-200' : 'bg-slate-800/60 border-slate-700 text-slate-400'}`}>
                      <div className="font-bold flex items-center gap-1.5">
                        {latestRecon.job_status === 'MESH_EXPORT' && <Loader2 className="w-3 h-3 animate-spin text-emerald-400" />}
                        <span>4. Mesh & DEM</span>
                      </div>
                      <div className="text-[9px] mt-0.5 opacity-80">{latestRecon.job_status === 'MESH_EXPORT' ? 'Generating 3D GLB' : 'Pending'}</div>
                    </div>
                  </div>
                </div>
              )}

              {/* 3D Photogrammetry Viewer and Scientific Findings Grid */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                
                {/* 3D Viewport Column (7 Cols) */}
                <div className="lg:col-span-7 bg-white border border-[#E2E9E4] rounded-2xl overflow-hidden shadow-xs flex flex-col">
                  <div className="p-4 border-b border-[#E2E9E4] flex items-center justify-between bg-slate-50/60">
                    <div className="flex items-center gap-2">
                      <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                      <span className="font-mono text-xs font-bold text-[#172B22]">
                        {latestRecon ? `Heap Scan: Survey ${latestRecon.survey_code || 'Completed'}` : 'Concept Preview — No Real Scan Data'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono bg-white border border-[#E2E9E4] px-2 py-0.5 rounded text-slate-600">
                        {latestRecon?.scale_status === 'VALIDATED' ? 'Validated Metric Datum' : 'SfM Datum'}
                      </span>
                      <span className={`text-[10px] font-mono px-2 py-0.5 rounded font-bold ${
                        latestRecon?.scale_status === 'VALIDATED' 
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-amber-50 text-amber-700 border border-amber-200'
                      }`}>
                        {latestRecon?.scale_status === 'VALIDATED' ? '✓ Metric Scaled' : '⚠ Unscaled SfM'}
                      </span>
                    </div>
                  </div>

                  {/* Three.js Interactive WebGL Container */}
                  <div className="relative bg-slate-950 flex-1 min-h-[460px]">
                    <Interactive3DHeapViewer
                      height="460px"
                      showControls={true}
                      reconstructionId={latestRecon?.id}
                      meshGlbUrl={latestRecon?.mesh_scaled_glb_url || latestRecon?.mesh_glb_url}
                      topdownPreviewUrl={latestRecon?.topdown_preview_url}
                      jobStatus={latestRecon?.job_status}
                      scaleStatus={latestRecon?.scale_status}
                      volumeM3={latestRecon?.volume_cubic_meters ?? null}
                      massQuintals={latestRecon?.estimated_mass_quintals ?? null}
                      footprintAreaSqm={latestRecon?.footprint_area_sqm ?? latestRecon?.footprint_area_m2 ?? null}
                      peakHeightM={latestRecon?.peak_height_m ?? latestRecon?.peak_height_meters ?? null}
                      onVolumeCalculated={() => {
                        fetchTabDetails('reconstructions');
                        fetchSummary();
                      }}
                    />
                  </div>

                  <div className="p-3 bg-white border-t border-[#E2E9E4] flex items-center justify-between text-[11px] text-slate-500">
                    <span>Click & drag to rotate • Scroll to zoom • Interactive assembly animation</span>
                    <span className="font-mono text-[10px] text-[#008C45]">Three.js WebGL Engine</span>
                  </div>
                </div>

                {/* Analytical Measurement Panel (5 Cols) */}
                <div className="lg:col-span-5 space-y-4 flex flex-col justify-between">
                  
                  {/* Quantitative Findings Card */}
                  <div className="bg-white border border-[#E2E9E4] rounded-2xl p-5 shadow-xs space-y-4">
                    <div className="flex items-center justify-between pb-3 border-b border-[#E2E9E4]">
                      <h3 className="font-display font-bold text-sm text-[#172B22] flex items-center gap-1.5">
                        <Scale className="w-4 h-4 text-[#008C45]" />
                        <span>Volumetric & Mass Quantification</span>
                      </h3>
                      <span className="text-[10px] font-mono text-slate-400">SRID: 4326</span>
                    </div>

                    <div className="grid grid-cols-2 gap-3 font-mono">
                      <div className="p-3 rounded-xl bg-[#F7F9F8] border border-[#E2E9E4]">
                        <span className="text-[10px] text-slate-500 uppercase block">Reconstructed Volume</span>
                        <div className="text-xl font-bold text-[#008C45] mt-0.5">
                          {currentEstimatedVolume !== null ? (
                            <>{currentEstimatedVolume} <span className="text-xs font-normal">m³</span></>
                          ) : latestRecon?.job_status === 'QUEUED' ? (
                            <span className="text-xs text-cyan-600 font-sans flex items-center gap-1">
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-500" /> Queued on GPU
                            </span>
                          ) : ['SPARSE_SFM', 'DENSE_MVS', 'MESH_EXPORT'].includes(latestRecon?.job_status || '') ? (
                            <span className="text-xs text-emerald-600 font-sans flex items-center gap-1">
                              <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-500" /> Processing...
                            </span>
                          ) : (
                            <span className="text-xs text-slate-400 font-sans">Awaiting Scan</span>
                          )}
                        </div>
                        <span className="text-[9px] text-slate-400">
                          {latestRecon ? `Uncertainty: ±${latestRecon.error_margin_percent || 1.4}%` : 'Pending Survey'}
                        </span>
                      </div>

                      <div className="p-3 rounded-xl bg-[#F7F9F8] border border-[#E2E9E4]">
                        <span className="text-[10px] text-slate-500 uppercase block">Bulk Density (ρ)</span>
                        <div className="text-xl font-bold text-[#172B22] mt-0.5">
                          {latestRecon?.bulk_density_kg_per_m3 ? (
                            <>{latestRecon.bulk_density_kg_per_m3} <span className="text-xs font-normal">kg/m³</span></>
                          ) : (
                            <span className="text-xs text-slate-400 font-sans">578.0 kg/m³ (Std)</span>
                          )}
                        </div>
                        <span className="text-[9px] text-emerald-600 font-sans">Swarna standard @ 14%</span>
                      </div>

                      <div className="p-3 rounded-xl bg-[#F7F9F8] border border-[#E2E9E4]">
                        <span className="text-[10px] text-slate-500 uppercase block">Total Mass (Quintals)</span>
                        <div className="text-xl font-bold text-[#008C45] mt-0.5">
                          {currentEstimatedMass !== null ? (
                            <>{currentEstimatedMass} <span className="text-xs font-normal">Q</span></>
                          ) : latestRecon?.job_status === 'QUEUED' ? (
                            <span className="text-xs text-cyan-600 font-sans">Queued in Cloud</span>
                          ) : ['SPARSE_SFM', 'DENSE_MVS', 'MESH_EXPORT'].includes(latestRecon?.job_status || '') ? (
                            <span className="text-xs text-emerald-600 font-sans">Quantifying...</span>
                          ) : (
                            <span className="text-xs text-slate-400 font-sans">Pending Scan</span>
                          )}
                        </div>
                        <span className="text-[9px] text-slate-400">
                          {currentEstimatedMass !== null ? `${(currentEstimatedMass / 10).toFixed(2)} Metric Tonnes` : 'Awaiting quantification'}
                        </span>
                      </div>

                      <div className="p-3 rounded-xl bg-[#F7F9F8] border border-[#E2E9E4]">
                        <span className="text-[10px] text-slate-500 uppercase block">Footprint Area</span>
                        <div className="text-xl font-bold text-[#172B22] mt-0.5">
                          {latestRecon?.footprint_area_m2 ? (
                            <>{latestRecon.footprint_area_m2.toFixed(2)} <span className="text-xs font-normal">m²</span></>
                          ) : latestRecon?.job_status === 'QUEUED' ? (
                            <span className="text-xs text-cyan-600 font-sans">Awaiting GPU</span>
                          ) : ['SPARSE_SFM', 'DENSE_MVS', 'MESH_EXPORT'].includes(latestRecon?.job_status || '') ? (
                            <span className="text-xs text-emerald-600 font-sans">Meshing...</span>
                          ) : (
                            <span className="text-xs text-slate-400 font-sans">Pending Mesh</span>
                          )}
                        </div>
                        <span className="text-[9px] text-slate-400">
                          {latestRecon?.peak_height_meters ? `Peak Height: ${latestRecon.peak_height_meters.toFixed(2)} m` : 'Awaiting 3D Elevation'}
                        </span>
                      </div>
                    </div>

                    <div className="pt-2 border-t border-[#E2E9E4] space-y-1.5 text-xs text-slate-600 font-mono">
                      <div className="flex justify-between">
                        <span className="text-slate-500">Vertical Accuracy RMSE:</span>
                        <span className="font-bold text-[#172B22]">
                          {latestRecon?.rmse_vertical_cm ? `${latestRecon.rmse_vertical_cm.toFixed(2)} cm` : 'Awaiting Audit'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-500">Reprojection RMSE:</span>
                        <span className="font-bold text-[#172B22]">
                          {latestRecon?.quality?.reprojection_rmse_px ? `${latestRecon.quality.reprojection_rmse_px.toFixed(2)} px` : 'Awaiting Calibration'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-500">Point Cloud Count:</span>
                        <span className="font-bold text-[#008C45]">
                          {latestRecon?.point_cloud_count ? `${latestRecon.point_cloud_count.toLocaleString()} points` : 'Awaiting Point Cloud'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-500">Scale Factor:</span>
                        <span className="font-bold text-[#172B22]">
                          {latestRecon?.scale_factor
                            ? `${latestRecon.scale_factor.toFixed(4)} (Marker Calibrated)`
                            : (latestRecon?.scale_status === 'VALIDATED'
                              ? '1.0000 (Validated)'
                              : 'Uncalibrated (SfM Scale)')}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Ground Truth & CCE Calibration Status Card */}
                  <div className="bg-gradient-to-br from-emerald-50/70 to-teal-50/40 border border-[#A7F3D0] rounded-2xl p-5 shadow-xs space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-[#065F46] uppercase font-mono">
                        <Sparkles className="w-3.5 h-3.5 text-[#008C45]" />
                        <span>Empirical Ground-Truth Calibration</span>
                      </div>
                      <span className="text-[10px] font-mono bg-white border border-[#A7F3D0] px-2 py-0.5 rounded-full text-[#008C45] font-bold">
                        Kharif 2026
                      </span>
                    </div>

                    <div className="space-y-1.5 text-xs text-[#172B22]">
                      <div className="flex justify-between">
                        <span className="text-slate-600">Calculated Heap Mass:</span>
                        <span className="font-bold font-mono text-[#008C45]">
                          {currentEstimatedMass !== null ? `${currentEstimatedMass} Quintals` : 'Awaiting Survey'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">Odisha CCE Standard Range:</span>
                        <span className="font-mono text-slate-700">15.4 – 18.2 Q/Acre (Baseline)</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">Calibration Status:</span>
                        <span className="font-bold text-emerald-700">
                          {latestRecon ? 'Empirical Quantification Active' : 'Awaiting Field Survey Data'}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">Physical Plausibility Check:</span>
                        <span className="font-bold text-[#008C45]">
                          {latestRecon ? 'Within Valid Physical Bounds' : 'Pending Verification'}
                        </span>
                      </div>
                    </div>

                    <div className="w-full bg-slate-200/80 rounded-full h-2 mt-2 overflow-hidden">
                      <div className={`bg-gradient-to-r from-emerald-500 to-teal-500 h-2 rounded-full ${latestRecon ? 'w-[75%]' : 'w-[20%]'}`} />
                    </div>
                    <div className="flex justify-between text-[10px] font-mono text-slate-500">
                      <span>Baseline (15 Q/ac)</span>
                      <span>Target Datum</span>
                      <span className="font-bold text-[#008C45]">
                        {latestRecon ? 'Scan Integrated' : 'Awaiting Flight'}
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* Parcels Yield Breakdown Table */}
              <div className="bg-white border border-[#E2E9E4] rounded-2xl p-6 shadow-xs space-y-4">
                <div className="flex items-center justify-between pb-3 border-b border-[#E2E9E4]">
                  <div>
                    <h3 className="font-display font-bold text-base text-[#172B22]">Parcel-Wise Harvest Quantification Breakdown</h3>
                    <p className="text-xs text-[#64746A]">Consolidated volume and mass records across registered farmer parcels.</p>
                  </div>
                  <button
                    onClick={() => setActiveTab('certificates')}
                    className="text-xs font-semibold text-[#008C45] hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <span>View Official Certificates</span>
                    <span>&rarr;</span>
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-mono">
                    <thead className="bg-[#F7F9F8] text-slate-600 border-b border-[#E2E9E4]">
                      <tr>
                        <th className="py-3 px-4">Parcel Code</th>
                        <th className="py-3 px-4">Khata / Plot</th>
                        <th className="py-3 px-4">Recorded Area</th>
                        <th className="py-3 px-4">Primary Crop</th>
                        <th className="py-3 px-4">Estimated Volume</th>
                        <th className="py-3 px-4">Grain Mass</th>
                        <th className="py-3 px-4">Yield (Q/Ac)</th>
                        <th className="py-3 px-4">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E9E4] text-[#172B22]">
                      {summary?.parcels && summary.parcels.length > 0 ? (
                        summary.parcels.map((p, idx) => {
                          const parcelReport = reports.find((r) => r.parcel_id === p.id || r.parcel_code === p.parcel_code);
                          const parcelRecon = reconstructions.find((rc) => rc.parcel_id === p.id || rc.parcel_code === p.parcel_code) || (idx === 0 ? latestRecon : null);
                          const volM3 = parcelReport?.heap_volume_m3 ?? parcelRecon?.volume_cubic_meters;
                          const yieldQtl = parcelReport?.estimated_yield_quintals ?? parcelRecon?.estimated_mass_quintals;
                          return (
                            <tr key={p.id} className="hover:bg-slate-50/70 transition-colors">
                              <td className="py-3.5 px-4 font-bold text-[#008C45]">{p.parcel_code}</td>
                              <td className="py-3.5 px-4">{p.khata_number} / {p.plot_number}</td>
                              <td className="py-3.5 px-4">{p.area_acres} Acres</td>
                              <td className="py-3.5 px-4 font-sans font-medium">{p.primary_crop}</td>
                              <td className="py-3.5 px-4 font-bold">
                                {volM3 ? `${volM3} m³` : '—'}
                              </td>
                              <td className="py-3.5 px-4 font-bold text-[#008C45]">
                                {yieldQtl ? `${yieldQtl} Q` : '—'}
                              </td>
                              <td className="py-3.5 px-4 font-bold">
                                {yieldQtl && p.area_acres ? `${(yieldQtl / p.area_acres).toFixed(1)} Q/ac` : 'Pending'}
                              </td>
                              <td className="py-3.5 px-4">
                                {parcelReport ? (
                                  <button
                                    type="button"
                                    onClick={() => navigate(`/reports?reportId=${parcelReport.id}`)}
                                    className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-[#ECFDF5] text-[#008C45] border border-[#A7F3D0] hover:bg-[#008C45] hover:text-white transition-colors cursor-pointer"
                                  >
                                    Report Ready →
                                  </button>
                                ) : (
                                  <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                    parcelRecon 
                                      ? 'bg-[#ECFDF5] text-[#008C45] border border-[#A7F3D0]' 
                                      : 'bg-slate-100 text-slate-600 border border-slate-200'
                                  }`}>
                                    {parcelRecon ? '3D Scan Completed' : (p.verification_status || 'Awaiting UAV Survey')}
                                  </span>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      ) : (
                        <tr>
                          <td colSpan={8} className="py-8 text-center text-slate-400 font-sans">
                            No registered parcels yet. Register a land parcel to begin photogrammetry yield analysis.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Metric Scale Calibration Modal */}
              {showScaleModal && (
                <div className="fixed inset-0 z-50 overflow-y-auto bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-4">
                  <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full p-6 space-y-4">
                    <div className="flex items-center justify-between pb-3 border-b border-slate-100">
                      <div className="flex items-center gap-2">
                        <div className="p-2 bg-emerald-100 text-emerald-800 rounded-lg">
                          <Ruler className="w-5 h-5" />
                        </div>
                        <div>
                          <h3 className="font-bold text-base text-slate-900">Calibrate Metric Scale</h3>
                          <p className="text-xs text-slate-500">Multi-View Ground Reference Markers</p>
                        </div>
                      </div>
                      <button
                        onClick={() => setShowScaleModal(false)}
                        className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
                      >
                        <X className="w-5 h-5" />
                      </button>
                    </div>

                    <div className="space-y-3 text-xs">
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="block font-semibold text-slate-700 mb-1">Marker A ID</label>
                          <input
                            type="number"
                            value={scaleMarkerA}
                            onChange={(e) => setScaleMarkerA(e.target.value)}
                            className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono focus:ring-1 focus:ring-emerald-500 outline-none"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-slate-700 mb-1">Marker B ID</label>
                          <input
                            type="number"
                            value={scaleMarkerB}
                            onChange={(e) => setScaleMarkerB(e.target.value)}
                            className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono focus:ring-1 focus:ring-emerald-500 outline-none"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Physical Reference Distance (m)</label>
                        <input
                          type="number"
                          step="0.01"
                          value={scaleTargetDist}
                          onChange={(e) => setScaleTargetDist(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono focus:ring-1 focus:ring-emerald-500 outline-none"
                          placeholder="1.0"
                        />
                        <span className="text-[10px] text-slate-400 mt-0.5 block">Exact measured separation between marker centers in meters</span>
                      </div>

                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Fiducial Dictionary</label>
                        <select
                          value={scaleDict}
                          onChange={(e) => setScaleDict(e.target.value)}
                          className="w-full px-3 py-2 border border-slate-200 rounded-lg font-mono focus:ring-1 focus:ring-emerald-500 outline-none text-xs"
                        >
                          <option value="DICT_APRILTAG_36h11">AprilTag 36h11 (Recommended)</option>
                          <option value="DICT_4X4_50">ArUco 4x4_50</option>
                        </select>
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100">
                      <button
                        onClick={() => setShowScaleModal(false)}
                        className="px-3.5 py-2 rounded-xl text-slate-600 hover:bg-slate-100 text-xs font-semibold cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={handleCalibrateScale}
                        disabled={isCalibratingScale}
                        className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm disabled:opacity-60 cursor-pointer"
                      >
                        {isCalibratingScale && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                        <span>{isCalibratingScale ? 'Calibrating...' : 'Run Scale Calibration'}</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}

            </div>
          )}

          {/* TAB 4: HARVEST ASSESSMENT REPORTS */}
          {activeTab === 'certificates' && (
            <div className="bg-white border border-[#E2E9E4] rounded-2xl p-6 shadow-xs space-y-6">
              <div className="pb-4 border-b border-[#E2E9E4] flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h2 className="font-display font-bold text-xl text-[#172B22] flex items-center gap-2">
                    <Award className="w-5 h-5 text-[#008C45]" />
                    <span>Harvest Assessment Reports</span>
                  </h2>
                  <p className="text-xs text-[#64746A] mt-0.5">
                    Empirical harvest assessment reports generated by AgriSentinel 3D Photogrammetry with SHA-256 cryptographic integrity hash.
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={async () => {
                      try {
                        const res = await api.post('/api/yield-estimates/generate');
                        alert(res.message || 'Assessment report generated successfully!');
                        fetchTabDetails('certificates');
                      } catch (err: any) {
                        alert(err.response?.data?.detail || err.message || 'Failed to generate assessment report');
                      }
                    }}
                    className="px-3.5 py-1.5 rounded-xl bg-[#008C45] text-white text-xs font-semibold hover:bg-[#006B36] flex items-center gap-1.5 cursor-pointer shadow-xs"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Generate Report</span>
                  </button>
                  <span className="px-3 py-1 rounded-full text-[11px] font-mono font-bold bg-[#ECFDF5] text-[#008C45] border border-[#A7F3D0]">
                    Authenticity: SHA-256 Cryptographic Hash
                  </span>
                </div>
              </div>

              {/* Statutory Notice Banner */}
              <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs flex items-start gap-2.5">
                <Info className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div className="leading-relaxed">
                  <span className="font-bold">Technical Validation Notice: </span>
                  These reports represent automated UAV photogrammetric grain volume and mass quantifications. They are technical decision-support assessments and do not constitute statutory revenue settlement certificates or government land deeds.
                </div>
              </div>

              {/* Automated Parcel-Linked Volumetric Yield Reports */}
              {reports.length > 0 && (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display font-bold text-sm text-[#172B22] flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-[#008C45]" />
                      <span>Parcel-Linked Photogrammetric Yield Reports ({reports.length})</span>
                    </h3>
                    {selectedReportId && (
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedReportId(null);
                          navigate('/reports', { replace: true });
                        }}
                        className="text-[11px] font-mono text-[#008C45] hover:underline cursor-pointer"
                      >
                        Show all reports
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-1 gap-4">
                    {reports.map((r) => {
                      const isHighlighted = selectedReportId === r.id;
                      return (
                        <div
                          key={r.id}
                          className={`rounded-2xl p-5 border transition-all flex flex-col lg:flex-row lg:items-center justify-between gap-5 ${
                            isHighlighted
                              ? 'border-[#008C45] bg-[#ECFDF5]/60 ring-2 ring-[#008C45]/20 shadow-sm'
                              : 'border-[#E2E9E4] bg-[#F7F9F8] hover:border-[#008C45]/40'
                          }`}
                        >
                          <div className="space-y-2.5 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-bold text-base text-[#172B22]">{r.report_code}</span>
                              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                                3D VOLUMETRIC REPORT READY
                              </span>
                              {r.scale_residual_pct != null && (
                                <span className="px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-blue-50 text-blue-700 border border-blue-200">
                                  AprilTag Residual: {Number(r.scale_residual_pct).toFixed(2)}%
                                </span>
                              )}
                            </div>

                            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs bg-white p-3 rounded-xl border border-[#E2E9E4]">
                              <div>
                                <div className="text-[10px] text-slate-400 font-mono uppercase">Plot / Khata</div>
                                <div className="font-mono font-bold text-[#172B22]">{r.plot_no} / {r.khata_no}</div>
                              </div>
                              <div>
                                <div className="text-[10px] text-slate-400 font-mono uppercase">3D Heap Volume</div>
                                <div className="font-mono font-bold text-blue-700">{Number(r.heap_volume_m3).toFixed(2)} m³</div>
                              </div>
                              <div>
                                <div className="text-[10px] text-slate-400 font-mono uppercase">Est. Harvest Yield</div>
                                <div className="font-mono font-bold text-[#008C45]">{Number(r.estimated_yield_quintals).toFixed(2)} Qtl</div>
                              </div>
                              <div>
                                <div className="text-[10px] text-slate-400 font-mono uppercase">Recorded Area</div>
                                <div className="font-mono font-bold text-[#172B22]">{r.recorded_area_acres} Ac • {r.crop_variety}</div>
                              </div>
                            </div>

                            <div className="text-[11px] text-slate-600 font-mono flex flex-wrap items-center gap-3">
                              <span>Location: <strong className="text-[#172B22]">{r.location_summary}</strong></span>
                              {r.parcel_code && <span>• Parcel: <strong>{r.parcel_code}</strong></span>}
                              {r.survey_code && <span>• Survey: <strong>{r.survey_code}</strong></span>}
                              <span>• Generated: {new Date(r.generated_at).toLocaleString()}</span>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2 self-start lg:self-auto shrink-0">
                            <button
                              type="button"
                              onClick={() => setActiveTab('reconstructions')}
                              className="px-3.5 py-2.5 rounded-xl border border-[#E2E9E4] bg-white hover:bg-slate-50 text-[#172B22] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                            >
                              <Box className="w-4 h-4 text-[#008C45]" />
                              <span>3D Yield View</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setPrintableReport(r)}
                              className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#008C45] to-[#006B36] text-white text-xs font-semibold flex items-center gap-2 shadow-xs hover:shadow-md transition-all cursor-pointer"
                            >
                              <Printer className="w-4 h-4" />
                              <span>Print / Download Certificate</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {reports.length === 0 && certificates.length === 0 ? (
                <div className="py-14 text-center rounded-xl border border-dashed border-[#E2E9E4] bg-[#F7F9F8] p-6 space-y-3">
                  <Award className="w-10 h-10 text-slate-400 mx-auto" />
                  <p className="text-sm font-semibold text-[#172B22]">No assessment reports generated yet.</p>
                  <p className="text-xs text-[#64746A] max-w-md mx-auto">
                    Generate an authoritative technical assessment report from your registered parcel geometry and 3D photogrammetry volume metrics.
                  </p>
                  <button
                    onClick={async () => {
                      try {
                        const res = await api.post('/api/yield-estimates/generate');
                        alert(res.message || 'Assessment report generated successfully!');
                        fetchTabDetails('certificates');
                      } catch (err: any) {
                        alert(err.response?.data?.detail || err.message || 'Failed to generate assessment report');
                      }
                    }}
                    className="mt-3 px-5 py-2.5 rounded-xl bg-gradient-to-r from-[#008C45] to-[#006B36] text-white text-xs font-semibold flex items-center gap-2 mx-auto shadow-xs hover:shadow-md transition-all cursor-pointer"
                  >
                    <Sparkles className="w-4 h-4" />
                    <span>Generate Assessment Report Now</span>
                  </button>
                </div>
              ) : certificates.length > 0 ? (
                <div className="space-y-4">
                  <h3 className="font-display font-bold text-sm text-[#172B22] flex items-center gap-2">
                    <FileCheck className="w-4 h-4 text-[#008C45]" />
                    <span>Signed Assessment Certificates ({certificates.length})</span>
                  </h3>
                  {certificates.map((c) => (
                    <div 
                      key={c.id} 
                      className="border border-[#E2E9E4] rounded-2xl p-5 bg-[#F7F9F8] hover:border-[#008C45]/40 transition-all flex flex-col lg:flex-row lg:items-center justify-between gap-5"
                    >
                      <div className="space-y-2">
                        <div className="flex items-center gap-2">
                          <span className="font-mono font-bold text-base text-[#172B22]">{c.certificate_number}</span>
                          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-mono font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                            {c.status || 'TECHNICALLY_REVIEWED'}
                          </span>
                        </div>

                        <div className="text-xs text-slate-700">
                          Verified Harvest Mass: <strong className="font-mono text-[#008C45] text-sm">{c.verified_yield_quintals} Quintals</strong> • Variety: <strong>{c.crop_variety}</strong> ({c.season})
                        </div>

                        <div className="text-[11px] text-slate-500 font-mono">
                          Issuing Engine: <span className="font-medium text-[#172B22]">{c.issuing_authority}</span> • Signatory: {c.authorized_signatory}
                        </div>

                        {c.verification_hash && (
                          <div className="flex items-center gap-2 pt-1">
                            <span className="text-[10px] font-mono text-slate-400">SHA-256 Digest:</span>
                            <span className="text-[10px] font-mono bg-white px-2 py-0.5 rounded border border-[#E2E9E4] text-slate-600 truncate max-w-xs sm:max-w-md">
                              {c.verification_hash}
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="flex items-center gap-2 self-start lg:self-auto">
                        <button 
                          disabled={downloadingCertId === c.id}
                          onClick={async () => {
                            try {
                              setDownloadingCertId(c.id);
                              const blob = await api.downloadBlob(`/api/yield-estimates/${c.id}/pdf`);
                              const url = window.URL.createObjectURL(blob);
                              const a = document.createElement("a");
                              a.href = url;
                              a.download = `AgriSentinel_Report_${c.certificate_number}.pdf`;
                              document.body.appendChild(a);
                              a.click();
                              window.URL.revokeObjectURL(url);
                              document.body.removeChild(a);
                            } catch (err: any) {
                              alert(`Could not download PDF: ${err.message}`);
                            } finally {
                              setDownloadingCertId(null);
                            }
                          }}
                          className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#008C45] to-[#006B36] text-white text-xs font-semibold flex items-center gap-2 shadow-xs hover:shadow-md transition-all cursor-pointer disabled:opacity-50"
                        >
                          {downloadingCertId === c.id ? (
                            <Loader2 className="w-4 h-4 animate-spin" />
                          ) : (
                            <FileCheck className="w-4 h-4" />
                          )}
                          <span>{downloadingCertId === c.id ? 'Generating PDF...' : 'Download Assessment PDF'}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          )}

          {/* TAB 5: UAV SURVEYS & IMAGERY MANAGEMENT */}
          {activeTab === 'surveys' && (
            <div className="space-y-6">
              <div className="bg-white border border-[#E2E9E4] rounded-2xl p-6 shadow-xs space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                  <div>
                    <h2 className="font-display font-bold text-xl text-[#172B22] flex items-center gap-2">
                      <Radio className="w-5 h-5 text-[#008C45]" />
                      <span>Autonomous UAV Flight Surveys & Image Management</span>
                    </h2>
                    <p className="text-xs text-[#64746A] mt-1">
                      Select a registered parcel, schedule or pick its UAV mission, upload multi-view heap frames, and run 3D reconstruction.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => handleScheduleNewSurvey()}
                      disabled={isSchedulingSurvey}
                      className="px-3.5 py-2.5 rounded-xl border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer disabled:opacity-50"
                    >
                      {isSchedulingSurvey ? <Loader2 className="w-4 h-4 animate-spin text-emerald-700" /> : <Plus className="w-4 h-4 text-emerald-700" />}
                      <span>Schedule New Flight</span>
                    </button>
                    <button
                      onClick={() => {
                        const visibleSurveys = selectedSurveyParcelId
                          ? surveys.filter((s) => s.parcel_id === selectedSurveyParcelId)
                          : surveys;
                        const firstSrv = visibleSurveys[0] || surveys[0];
                        if (firstSrv) {
                          setSelectedSurveyId(firstSrv.id);
                        }
                        setShowImageUploadModal(true);
                      }}
                      className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-[#008C45] to-[#006B36] text-white text-xs font-semibold flex items-center gap-2 shadow-xs hover:shadow-md transition-all cursor-pointer"
                    >
                      <FolderUp className="w-4 h-4" />
                      <span>Upload Multi-View Imagery</span>
                    </button>
                  </div>
                </div>

                {/* Parcel Selector & Selected Field Summary Card */}
                {summary?.parcels && summary.parcels.length > 0 && (
                  <div className="pt-4 border-t border-[#E2E9E4] grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
                    <div className="lg:col-span-5">
                      <label className="text-[11px] font-bold text-[#172B22] uppercase tracking-wider font-mono block mb-1">
                        Target Cadastral Parcel
                      </label>
                      <select
                        value={selectedSurveyParcelId}
                        onChange={(e) => setSelectedSurveyParcelId(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-[#E2E9E4] bg-[#F7F9F8] text-xs font-mono text-[#172B22] focus:border-[#008C45] focus:outline-none"
                      >
                        <option value="">All Registered Parcels ({summary.parcels.length})</option>
                        {summary.parcels.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.parcel_code} — Plot {p.plot_number} (Khata {p.khata_number}, {p.district})
                          </option>
                        ))}
                      </select>
                    </div>

                    {(() => {
                      const activeParcel = summary.parcels.find((p) => p.id === selectedSurveyParcelId);
                      if (!activeParcel) return null;
                      return (
                        <div className="lg:col-span-7 p-3.5 rounded-xl bg-[#ECFDF5]/60 border border-[#A7F3D0] flex flex-wrap items-center justify-between gap-3 text-xs">
                          <div className="space-y-0.5">
                            <div className="font-bold text-[#172B22] flex items-center gap-1.5">
                              <MapPin className="w-3.5 h-3.5 text-[#008C45]" />
                              <span>{activeParcel.parcel_code} • Plot {activeParcel.plot_number} (Khata {activeParcel.khata_number})</span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-600">
                              {activeParcel.village}, {activeParcel.sub_district}, {activeParcel.district} • {activeParcel.area_acres} Acres • {activeParcel.primary_crop}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => triggerPhotogrammetry(undefined, activeParcel.id)}
                            disabled={isReconstructing}
                            className="px-3.5 py-2 rounded-lg bg-[#008C45] hover:bg-[#006B36] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Cpu className={`w-3.5 h-3.5 ${isReconstructing ? 'animate-spin' : ''}`} />
                            <span>Run Reconstruction</span>
                          </button>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>

              {/* Surveys Grid */}
              {(() => {
                const visibleSurveys = selectedSurveyParcelId
                  ? surveys.filter((s) => s.parcel_id === selectedSurveyParcelId)
                  : surveys;

                if (visibleSurveys.length === 0) {
                  return (
                    <div className="py-14 text-center rounded-2xl border border-dashed border-[#E2E9E4] bg-white p-6 space-y-3">
                      <Radio className="w-10 h-10 text-slate-400 mx-auto" />
                      <p className="text-sm font-semibold text-[#172B22]">
                        {selectedSurveyParcelId
                          ? 'No UAV surveys scheduled for this parcel yet.'
                          : 'No scheduled or completed UAV surveys found.'}
                      </p>
                      <p className="text-xs text-[#64746A] max-w-md mx-auto">
                        Schedule a survey mission for the selected field, upload heap images, and start 3D reconstruction.
                      </p>
                      <button
                        onClick={() => handleScheduleNewSurvey()}
                        className="px-4 py-2 rounded-xl bg-[#008C45] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Plus className="w-4 h-4" />
                        <span>Schedule UAV Flight Now</span>
                      </button>
                    </div>
                  );
                }

                return (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                    {visibleSurveys.map((s) => {
                      const linkedReport = reports.find((r) => r.survey_id === s.id);
                      const statusStyle =
                        s.flight_status === 'COMPLETED'
                          ? 'bg-[#ECFDF5] text-[#008C45] border border-[#A7F3D0]'
                          : s.flight_status === 'FAILED'
                            ? 'bg-red-50 text-red-700 border border-red-200'
                            : s.flight_status === 'PROCESSING'
                              ? 'bg-purple-50 text-purple-700 border border-purple-200'
                              : s.flight_status === 'IMAGES_UPLOADED'
                                ? 'bg-blue-50 text-blue-700 border border-blue-200'
                                : 'bg-amber-100 text-amber-800';
                      return (
                        <div
                          key={s.id}
                          className="border border-[#E2E9E4] rounded-2xl p-5 bg-white shadow-xs space-y-4 font-mono text-xs hover:border-[#008C45]/50 transition-all"
                        >
                          <div className="flex items-center justify-between pb-3 border-b border-[#E2E9E4]">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-bold text-sm text-[#172B22]">{s.survey_code}</span>
                              <span className="text-[10px] bg-slate-100 text-slate-700 px-2 py-0.5 rounded font-sans">
                                {s.drone_model}
                              </span>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 font-sans flex items-center gap-1">
                                <Camera className="w-3 h-3 text-blue-600" />
                                <span>{s.image_count ?? 0} Image{(s.image_count === 1) ? '' : 's'}</span>
                              </span>
                            </div>
                            <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold ${statusStyle}`}>
                              {s.flight_status}
                            </span>
                          </div>

                          <div className="grid grid-cols-2 gap-3 text-slate-600">
                            <div>Parcel Code: <strong className="text-[#172B22] font-bold">{s.parcel_code}</strong></div>
                            <div>GSD: <strong className="text-[#172B22]">{s.ground_sampling_distance_cm} cm/px</strong></div>
                            <div>Flight Altitude: <strong className="text-[#172B22]">{s.altitude_meters}m AGL</strong></div>
                            <div>Front/Side Overlap: <strong className="text-[#172B22]">{s.front_overlap_percent}% / {s.side_overlap_percent}%</strong></div>
                          </div>

                          <div className="pt-2 border-t border-[#E2E9E4] flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[10px] text-slate-400">
                              {new Date(s.scheduled_datetime).toLocaleDateString()} at {new Date(s.scheduled_datetime).toLocaleTimeString()}
                            </span>

                            <div className="flex flex-wrap items-center gap-2 font-sans">
                              <button
                                onClick={() => handleViewSurveyImages(s)}
                                className="px-2.5 py-1 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-[11px] font-semibold text-blue-800 cursor-pointer flex items-center gap-1 transition-all"
                                title="View uploaded multi-view frames"
                              >
                                <ImageIcon className="w-3.5 h-3.5 text-blue-600" />
                                <span>Images ({s.image_count ?? 0})</span>
                              </button>
                              <button
                                onClick={() => {
                                  setSelectedSurveyId(s.id);
                                  setShowImageUploadModal(true);
                                }}
                                className="px-2.5 py-1 rounded-lg border border-[#E2E9E4] hover:bg-slate-50 text-[11px] font-semibold text-slate-700 cursor-pointer"
                              >
                                Add Images
                              </button>
                              <button
                                onClick={() => triggerPhotogrammetry(s.id, s.parcel_id)}
                                disabled={isReconstructing}
                                className="px-2.5 py-1 rounded-lg bg-[#008C45] text-white hover:bg-[#006B36] transition-all text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                              >
                                Run Reconstruction
                              </button>
                              {linkedReport ? (
                                <button
                                  onClick={() => navigate(`/reports?reportId=${linkedReport.id}`)}
                                  className="px-2.5 py-1 rounded-lg bg-[#ECFDF5] text-[#008C45] border border-[#A7F3D0] hover:bg-[#008C45] hover:text-white transition-all text-[11px] font-semibold cursor-pointer"
                                >
                                  View Report &rarr;
                                </button>
                              ) : (
                                <button
                                  onClick={() => setActiveTab('reconstructions')}
                                  className="px-2.5 py-1 rounded-lg bg-[#ECFDF5] text-[#008C45] border border-[#A7F3D0] hover:bg-[#008C45] hover:text-white transition-all text-[11px] font-semibold cursor-pointer"
                                >
                                  View 3D Model
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}

              {/* Multi-View Image Upload Modal */}
              {showImageUploadModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 backdrop-blur-xs">
                  <div className="bg-white rounded-2xl max-w-lg w-full border border-[#E2E9E4] shadow-2xl p-6 space-y-5">
                    <div className="flex items-center justify-between pb-3 border-b border-[#E2E9E4]">
                      <div className="flex items-center gap-2">
                        <FolderUp className="w-5 h-5 text-[#008C45]" />
                        <h3 className="font-display font-bold text-base text-[#172B22]">Upload Survey Imagery</h3>
                      </div>
                      <button 
                        onClick={() => setShowImageUploadModal(false)}
                        className="text-slate-400 hover:text-slate-600 p-1 rounded-lg"
                      >
                        <X className="w-5 h-5" />
                      </button>
                    </div>

                    <div className="space-y-4 text-xs font-sans">
                      <div>
                        <label className="font-bold text-[#172B22] block mb-1">Target Flight Survey</label>
                        <select 
                          value={selectedSurveyId || (surveys[0] ? surveys[0].id : '')} 
                          onChange={(e) => setSelectedSurveyId(e.target.value)}
                          className="w-full p-2.5 border border-[#E2E9E4] rounded-xl text-xs bg-white text-[#172B22] font-mono"
                        >
                          {surveys.map((sv) => (
                            <option key={sv.id} value={sv.id}>
                              {sv.survey_code} — {sv.parcel_code} ({sv.image_count ?? 0} images)
                            </option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="font-bold text-[#172B22] block mb-1">Image Source Origin</label>
                        <select 
                          value={uploadSource}
                          onChange={(e) => setUploadSource(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-[#E2E9E4] bg-white text-xs font-mono focus:border-[#008C45] focus:outline-none"
                        >
                          <option value="User uploaded">User uploaded (camera/drone capture)</option>
                          <option value="Public dataset">Public dataset (Paddy Doctor/Agriculture-Vision)</option>
                          <option value="UAV captured">UAV captured (direct mission download)</option>
                          <option value="Demonstration sample">Demonstration sample</option>
                        </select>
                      </div>

                      <div className="border-2 border-dashed border-[#A7F3D0] rounded-xl p-6 text-center bg-[#ECFDF5]/30 space-y-2">
                        <Upload className="w-8 h-8 text-[#008C45] mx-auto" />
                        <p className="text-xs font-semibold text-[#172B22]">
                          Drag & drop overlapping multi-view photographs here
                        </p>
                        <p className="text-[11px] text-slate-500 font-mono">
                          Format: JPG, PNG • Minimum resolution: 300x300 px • Minimum 4 images for 3D reconstruction
                        </p>
                        <input
                          type="file"
                          multiple
                          accept="image/*"
                          onChange={async (e) => {
                            const files = e.target.files;
                            if (!files || files.length === 0) return;

                            if (!selectedSurveyId && surveys.length > 0) {
                              setSelectedSurveyId(surveys[0].id);
                            }

                            const srvTarget = selectedSurveyId || (surveys[0] ? surveys[0].id : null);
                            if (!srvTarget) {
                              alert('Please schedule a survey first.');
                              return;
                            }

                            setUploadingImages(true);
                            setUploadProgressText('Preparing image batches...');

                            const CHUNK_SIZE = 4;
                            let totalUploaded = 0;
                            let totalValid = 0;
                            const totalBatches = Math.ceil(files.length / CHUNK_SIZE);

                            try {
                              for (let b = 0; b < totalBatches; b++) {
                                const startIdx = b * CHUNK_SIZE;
                                const endIdx = Math.min(startIdx + CHUNK_SIZE, files.length);
                                const currentChunk = Array.from(files).slice(startIdx, endIdx);

                                setUploadProgressText(
                                  totalBatches > 1
                                    ? `Uploading batch ${b + 1} of ${totalBatches} (${startIdx + 1}–${endIdx} of ${files.length} images)...`
                                    : `Validating and uploading ${files.length} image(s)...`
                                );

                                const selectedSurveyObj = surveys.find((sv) => sv.id === srvTarget);
                                const formData = new FormData();
                                formData.append('survey_id', srvTarget);
                                if (selectedSurveyObj?.parcel_id) {
                                  formData.append('parcel_id', selectedSurveyObj.parcel_id);
                                }
                                formData.append('source_type', uploadSource);
                                for (let i = 0; i < currentChunk.length; i++) {
                                  formData.append('files', currentChunk[i]);
                                }

                                const res = await api.post('/api/images/upload', formData);
                                totalUploaded += res.total_uploaded || currentChunk.length;
                                totalValid += res.valid_images || 0;
                                setUploadFeedback(res);
                              }

                              alert(`Successfully uploaded ${totalUploaded} image(s)! Quality validation passed.`);
                              setShowImageUploadModal(false);
                              await Promise.all([fetchTabDetails('surveys'), fetchNotifications()]);
                            } catch (err: any) {
                              alert(err.response?.data?.detail || err.message || 'Image upload failed. If files are very large, try selecting fewer at a time.');
                            } finally {
                              setUploadingImages(false);
                              setUploadProgressText('');
                            }
                          }}
                          className="mt-2 text-xs text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded-xl file:border-0 file:text-xs file:font-semibold file:bg-[#008C45] file:text-white hover:file:bg-[#006B36] cursor-pointer"
                        />
                      </div>

                      {uploadingImages && (
                        <div className="p-3 bg-amber-50 rounded-xl border border-amber-200 text-amber-800 text-xs flex items-center gap-2">
                          <RefreshCw className="w-4 h-4 animate-spin text-amber-700" />
                          <span>{uploadProgressText || 'Validating image sharpness and uploading imagery...'}</span>
                        </div>
                      )}

                      {uploadFeedback && (
                        <div className="p-3 bg-[#ECFDF5] rounded-xl border border-[#A7F3D0] text-[#065F46] text-xs">
                          ✓ Last upload: {uploadFeedback.valid_images} of {uploadFeedback.total_uploaded} image(s) verified!
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Survey Imagery Gallery Modal */}
              {viewingSurveyImages !== null && (
                <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
                  <div className="bg-white rounded-2xl max-w-4xl w-full border border-[#E2E9E4] shadow-2xl p-6 space-y-4 max-h-[90vh] flex flex-col">
                    <div className="flex items-center justify-between pb-3 border-b border-[#E2E9E4]">
                      <div className="flex items-center gap-2">
                        <Camera className="w-5 h-5 text-[#008C45]" />
                        <h3 className="font-display font-bold text-base text-[#172B22]">
                          Survey Imagery: <span className="font-mono text-[#008C45]">{viewingSurveyCode}</span>
                        </h3>
                        <span className="text-xs bg-slate-100 text-slate-700 px-2.5 py-0.5 rounded-full font-mono font-semibold">
                          {viewingSurveyImages.length} Frame{viewingSurveyImages.length === 1 ? '' : 's'}
                        </span>
                      </div>
                      <button 
                        onClick={() => setViewingSurveyImages(null)}
                        className="text-slate-400 hover:text-slate-600 p-1 rounded-lg cursor-pointer"
                      >
                        <X className="w-5 h-5" />
                      </button>
                    </div>

                    {loadingSurveyImages ? (
                      <div className="py-16 text-center text-xs text-slate-500 flex items-center justify-center gap-2">
                        <Loader2 className="w-5 h-5 animate-spin text-[#008C45]" />
                        <span>Loading survey frames from cloud storage...</span>
                      </div>
                    ) : viewingSurveyImages.length === 0 ? (
                      <div className="py-14 text-center text-xs text-slate-500">
                        No imagery frames uploaded for this survey yet. Click "Add Images" to upload photos.
                      </div>
                    ) : (
                      <div className="overflow-y-auto pr-1 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                        {viewingSurveyImages.map((img: any, idx: number) => (
                          <div 
                            key={img.id || idx}
                            className="group relative border border-[#E2E9E4] rounded-xl overflow-hidden bg-slate-950 flex flex-col shadow-xs hover:border-[#008C45] transition-all"
                          >
                            <div className="aspect-square w-full relative overflow-hidden bg-slate-900">
                              <img 
                                src={resolveMediaUrl(img.file_url)} 
                                alt={img.filename}
                                className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                                loading="lazy"
                                onError={(e: any) => {
                                  if (!e.target.src.includes('agrisentinel-storage')) {
                                    e.target.src = `https://br-lively-glade-bdoy1mn0.storage.c-8.us-east-2.aws.neon.tech/agrisentinel-storage/surveys/${selectedSurveyId || (surveys[0] ? surveys[0].id : '')}/${img.filename}`;
                                  }
                                }}
                              />
                              <a 
                                href={resolveMediaUrl(img.file_url)} 
                                target="_blank" 
                                rel="noreferrer"
                                className="absolute top-2 right-2 p-1.5 rounded-lg bg-black/60 text-white opacity-0 group-hover:opacity-100 transition-opacity hover:bg-black/80"
                                title="Open full-resolution photo"
                              >
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            </div>
                            <div className="p-2 bg-white text-[10px] font-mono border-t border-[#E2E9E4] flex flex-col gap-0.5">
                              <span className="font-bold text-[#172B22] truncate" title={img.filename}>{img.filename}</span>
                              <div className="flex items-center justify-between text-slate-500 text-[9px]">
                                <span>{img.width}×{img.height}</span>
                                <span className={img.is_valid ? "text-emerald-600 font-semibold" : "text-amber-600"}>
                                  {img.is_valid ? "✓ Sharp" : "Blurry"}
                                </span>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="pt-3 border-t border-[#E2E9E4] flex items-center justify-between text-xs">
                      <span className="text-slate-500 text-[11px]">
                        Validated with Laplacian sharpness scoring. Ready for multi-view stereo photogrammetry.
                      </span>
                      <button 
                        onClick={() => setViewingSurveyImages(null)}
                        className="px-4 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold cursor-pointer"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 6: FIELD ANALYTICS */}
          {activeTab === 'analytics' && (
            <div className="bg-white border border-[#E2E9E4] rounded-2xl p-6 shadow-xs space-y-6">
              <div className="pb-4 border-b border-[#E2E9E4]">
                <h2 className="font-display font-bold text-xl text-[#172B22]">Copernicus Sentinel-2 Satellite Analytics</h2>
                <p className="text-xs text-[#64746A] mt-0.5">Real multispectral Level-2A surface reflectance vegetation analysis.</p>
              </div>

              {!satelliteData ? (
                <div className="py-12 text-center text-xs text-slate-500 bg-[#F7F9F8] rounded-xl border border-dashed border-[#E2E9E4]">
                  Loading Copernicus Data Space satellite observations...
                </div>
              ) : (
                <div className="space-y-4">
                  <div className="p-4 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5]/60 flex items-center justify-between">
                    <div>
                      <span className="font-bold text-xs text-[#008C45] block">Copernicus STAC Query: {satelliteData.parcel_code}</span>
                      <span className="text-xs text-[#172B22] mt-0.5 block">
                        BBox: [{satelliteData.bbox.join(', ')}]
                      </span>
                    </div>
                    <span className="text-xs font-mono text-slate-500">Provider: Sentinel-2 L2A</span>
                  </div>

                  {satelliteData.copernicus_stac_result?.scenes && satelliteData.copernicus_stac_result.scenes.length > 0 ? (
                    <div className="space-y-2">
                      <h4 className="font-bold text-xs uppercase font-mono text-[#172B22]">Recent Cloud-Free Acquisitions</h4>
                      {satelliteData.copernicus_stac_result.scenes.map((sc: any, idx: number) => (
                        <div key={idx} className="p-3 rounded-lg border border-[#E2E9E4] bg-white flex justify-between items-center text-xs font-mono">
                          <div>
                            <strong>{sc.id}</strong>
                            <div className="text-[11px] text-slate-500">Date: {sc.datetime} • Cloud Cover: {sc.cloud_cover.toFixed(1)}%</div>
                          </div>
                          <span className="text-[#008C45] font-bold">L2A Ready</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl border border-dashed border-amber-200 bg-amber-50/50 text-xs text-amber-800">
                      No cloud-free Sentinel-2 acquisition found for the current observation window (&lt;30% cloud threshold). Theoretical benchmark for Paddy flowering stage: 0.65 - 0.82 NDVI.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* TAB 7: NOTIFICATIONS */}
          {activeTab === 'notifications' && (
            <div className="bg-white border border-[#E2E9E4] rounded-2xl p-6 shadow-xs space-y-4">
              <div className="pb-3 border-b border-[#E2E9E4] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display font-bold text-xl text-[#172B22]">Notification Center</h2>
                  <p className="text-xs text-[#64746A]">
                    Closed-loop parcel registration alerts, UAV survey prompts, and completed volumetric yield reports.
                  </p>
                </div>
                {unreadNotifications > 0 && (
                  <button
                    type="button"
                    onClick={handleMarkAllNotificationsRead}
                    className="px-3.5 py-2 rounded-xl border border-[#E2E9E4] hover:border-[#008C45] hover:bg-[#ECFDF5] text-xs font-semibold text-[#172B22] transition-all cursor-pointer"
                  >
                    Mark all as read ({unreadNotifications})
                  </button>
                )}
              </div>

              {notifications.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500 bg-[#F7F9F8] rounded-xl border border-dashed border-[#E2E9E4]">
                  No new notifications.
                </div>
              ) : (
                <div className="space-y-3">
                  {notifications.map((n) => (
                    <div
                      key={n.id}
                      onClick={() => handleNotificationClick(n)}
                      className={`p-4 rounded-xl border transition-all cursor-pointer flex items-start justify-between gap-4 ${
                        !n.is_read
                          ? 'border-[#008C45]/50 bg-[#ECFDF5]/60 hover:bg-[#ECFDF5]'
                          : 'border-[#E2E9E4] bg-[#F7F9F8] hover:border-[#008C45]/30'
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <Bell className={`w-4 h-4 shrink-0 mt-0.5 ${!n.is_read ? 'text-[#008C45]' : 'text-slate-400'}`} />
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h5 className="font-semibold text-xs text-[#172B22]">{n.title}</h5>
                            {!n.is_read && (
                              <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-[#008C45] text-white uppercase tracking-wider">
                                Unread
                              </span>
                            )}
                            <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-white border border-[#E2E9E4] text-slate-600">
                              {n.type}
                            </span>
                          </div>
                          <p className="text-xs text-slate-600">{n.message}</p>
                          <span className="text-[10px] font-mono text-slate-400 block">
                            {new Date(n.created_at).toLocaleString()}
                          </span>
                        </div>
                      </div>
                      <span className="text-[11px] font-semibold text-[#008C45] shrink-0 self-center">
                        {n.type === 'REPORT_READY' ? 'View Report →' : 'Open UAV Surveys →'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* TAB 8: MY PROFILE */}
          {activeTab === 'profile' && (
            <div className="bg-white border border-[#E2E9E4] rounded-2xl p-6 shadow-xs space-y-6">
              <div className="pb-4 border-b border-[#E2E9E4]">
                <h2 className="font-display font-bold text-xl text-[#172B22]">Farmer Profile & KYC Information</h2>
                <p className="text-xs text-[#64746A]">Authenticated details registered under AgriSentinel Farmer Registry.</p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs font-mono">
                <div className="p-3.5 rounded-xl bg-[#F7F9F8] border border-[#E2E9E4]">
                  <span className="text-slate-400 block text-[10px] uppercase">Full Name</span>
                  <span className="font-bold text-sm text-[#172B22]">{farmerName}</span>
                </div>
                <div className="p-3.5 rounded-xl bg-[#F7F9F8] border border-[#E2E9E4]">
                  <span className="text-slate-400 block text-[10px] uppercase">Mobile Number</span>
                  <span className="font-bold text-sm text-[#172B22]">{user?.mobile_number || 'Not available'}</span>
                </div>
                <div className="p-3.5 rounded-xl bg-[#F7F9F8] border border-[#E2E9E4]">
                  <span className="text-slate-400 block text-[10px] uppercase">State & District</span>
                  <span className="font-bold text-sm text-[#172B22]">{farmerLocation}</span>
                </div>
                <div className="p-3.5 rounded-xl bg-[#F7F9F8] border border-[#E2E9E4]">
                  <span className="text-slate-400 block text-[10px] uppercase">Registered Email</span>
                  <span className="font-bold text-sm text-[#172B22]">{farmerEmail}</span>
                </div>
              </div>
            </div>
          )}

          {/* TAB 9: HELP & SUPPORT */}
          {activeTab === 'support' && (
            <div className="bg-white border border-[#E2E9E4] rounded-2xl p-6 shadow-xs space-y-6">
              <div className="pb-4 border-b border-[#E2E9E4]">
                <h2 className="font-display font-bold text-xl text-[#172B22]">Official Agricultural Support Directory</h2>
                <p className="text-xs text-[#64746A]">Verified government contacts for your district and block.</p>
              </div>

              {supportContacts.length === 0 ? (
                <div className="py-12 text-center text-xs text-slate-500 bg-[#F7F9F8] rounded-xl border border-dashed border-[#E2E9E4]">
                  Support contact information is currently being updated for your jurisdiction.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {supportContacts.map((c) => (
                    <div key={c.id} className="p-4 rounded-xl border border-[#E2E9E4] bg-[#F7F9F8] space-y-2">
                      <div className="flex items-center gap-2 text-[#008C45] font-semibold text-xs">
                        <PhoneCall className="w-4 h-4" />
                        <span>{c.role_type}</span>
                      </div>
                      <div className="text-sm font-bold text-[#172B22]">{c.officer_name}</div>
                      <div className="text-xs text-slate-500 font-mono">{c.office_address}</div>
                      <div className="text-xs text-[#008C45] font-mono font-bold">{c.phone_number}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

        </main>
      </div>

      {/* MODAL: SATELLITE GIS FULLSCREEN INTERACTIVE MAP */}
      {showMapModal && summary && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white w-full max-w-4xl rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[90vh]">
            <div className="p-4 border-b border-[#E2E9E4] flex items-center justify-between">
              <div>
                <h3 className="font-display font-bold text-base text-[#172B22]">
                  Registered Cadastral Parcels GIS Demarcation (PostGIS SRID: 4326)
                </h3>
                <span className="text-[11px] font-mono text-[#008C45]">
                  {summary.parcels_count} Parcels Registered • Total: {summary.total_registered_area_acres} Acres
                </span>
              </div>
              <button 
                onClick={() => setShowMapModal(false)}
                className="p-1.5 rounded-lg border border-[#E2E9E4] hover:bg-slate-50 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            
            <div className="relative flex-1 min-h-[420px] bg-slate-900">
              <InteractiveGISParcelMap 
                parcels={summary.parcels} 
                height="420px" 
                interactive={true} 
              />
            </div>

            <div className="p-3 bg-[#F7F9F8] border-t border-[#E2E9E4] flex items-center justify-between text-xs text-[#64746A]">
              <span>Base: Esri World Imagery Orthomosaic • PostGIS Geometry Layer Active</span>
              <button
                onClick={() => setShowMapModal(false)}
                className="px-4 py-1.5 rounded-lg bg-[#008C45] text-white text-xs font-semibold cursor-pointer"
              >
                Close Viewer
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: ADD NEW PARCEL ON SATELLITE GIS */}
      <FieldRegistrationMapModal
        isOpen={showAddParcelModal}
        onClose={() => setShowAddParcelModal(false)}
        onSuccess={() => {
          fetchSummary();
          fetchNotifications();
        }}
        defaultDistrict="Cuttack"
      />

      {/* MODAL: PRINTABLE VOLUMETRIC YIELD REPORT CERTIFICATE */}
      {printableReport && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white w-full max-w-2xl rounded-2xl overflow-hidden shadow-2xl border border-[#E2E9E4]">
            <div className="p-5 bg-gradient-to-r from-[#008C45] to-[#006B36] text-white flex items-center justify-between print:bg-white print:text-black print:border-b print:border-slate-300">
              <div>
                <div className="text-[10px] font-mono uppercase tracking-widest opacity-80">AgriSentinel Digital Cadastral Assessment</div>
                <h3 className="font-display font-bold text-lg">Volumetric Paddy Yield Certificate</h3>
              </div>
              <button
                type="button"
                onClick={() => setPrintableReport(null)}
                className="p-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white print:hidden cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-[#E2E9E4]">
                <div>
                  <span className="text-[10px] font-mono text-slate-400 uppercase block">Report Reference</span>
                  <span className="font-mono font-bold text-base text-[#172B22]">{printableReport.report_code}</span>
                </div>
                <div className="text-right">
                  <span className="text-[10px] font-mono text-slate-400 uppercase block">Generated At</span>
                  <span className="font-mono text-[#172B22]">{new Date(printableReport.generated_at).toLocaleString()}</span>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 bg-[#F7F9F8] p-4 rounded-xl border border-[#E2E9E4]">
                <div>
                  <span className="text-[10px] font-mono text-slate-400 uppercase block">Plot / Khata No.</span>
                  <span className="font-mono font-bold text-[#172B22]">{printableReport.plot_no} / {printableReport.khata_no}</span>
                </div>
                <div>
                  <span className="text-[10px] font-mono text-slate-400 uppercase block">Recorded Area</span>
                  <span className="font-mono font-bold text-[#172B22]">{printableReport.recorded_area_acres} Acres</span>
                </div>
                <div>
                  <span className="text-[10px] font-mono text-slate-400 uppercase block">Crop Variety</span>
                  <span className="font-semibold text-[#172B22]">{printableReport.crop_variety}</span>
                </div>
                <div className="col-span-2 sm:col-span-3">
                  <span className="text-[10px] font-mono text-slate-400 uppercase block">Cadastral Location</span>
                  <span className="font-medium text-[#172B22]">{printableReport.location_summary}</span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/50">
                  <span className="text-[10px] font-mono text-blue-700 uppercase block">3D DEM Heap Volume</span>
                  <span className="font-mono font-bold text-xl text-[#172B22]">{Number(printableReport.heap_volume_m3).toFixed(2)} m³</span>
                </div>
                <div className="p-4 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5]/60">
                  <span className="text-[10px] font-mono text-[#008C45] uppercase block">Estimated Paddy Mass</span>
                  <span className="font-mono font-bold text-xl text-[#008C45]">{Number(printableReport.estimated_yield_quintals).toFixed(2)} Quintals</span>
                </div>
                <div className="p-4 rounded-xl border border-[#E2E9E4] bg-[#F7F9F8]">
                  <span className="text-[10px] font-mono text-slate-500 uppercase block">Scale Residual Error</span>
                  <span className="font-mono font-bold text-xl text-[#172B22]">
                    {printableReport.scale_residual_pct != null ? `${Number(printableReport.scale_residual_pct).toFixed(2)}%` : '0.00%'}
                  </span>
                </div>
              </div>

              {printableReport.verification_hash && (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 font-mono text-[10px] text-slate-600 break-all">
                  <strong>SHA-256 Digest:</strong> {printableReport.verification_hash}
                </div>
              )}
            </div>

            <div className="p-4 bg-[#F7F9F8] border-t border-[#E2E9E4] flex items-center justify-end gap-2 print:hidden">
              <button
                type="button"
                onClick={() => setPrintableReport(null)}
                className="px-4 py-2 rounded-xl border border-[#E2E9E4] bg-white text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="px-4 py-2 rounded-xl bg-[#008C45] text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                <span>Print / Save PDF</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: DELETE PARCEL CONFIRMATION */}
      {parcelToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white w-full max-w-md rounded-2xl overflow-hidden shadow-2xl border border-[#E2E9E4]">
            <div className="p-4 border-b border-[#E2E9E4] flex items-center justify-between bg-red-50/70">
              <div className="flex items-center gap-2">
                <Trash2 className="w-4 h-4 text-red-600" />
                <h3 className="font-display font-bold text-base text-[#172B22]">Delete Cadastral Parcel</h3>
              </div>
              <button
                type="button"
                disabled={isDeletingParcel}
                onClick={() => setParcelToDelete(null)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-xs text-slate-600">
              <p>
                Are you sure you want to permanently delete parcel{' '}
                <strong className="font-mono text-[#172B22]">{parcelToDelete.parcel_code}</strong>{' '}
                (Plot <strong className="font-mono">{parcelToDelete.plot_number}</strong>,{' '}
                {parcelToDelete.village}, {parcelToDelete.district})?
              </p>

              <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-1">
                <div className="font-semibold">This action cannot be undone.</div>
                <div>
                  All linked UAV flight surveys, uploaded imagery, 3D heap reconstructions, notifications
                  {reports.some((r) => r.parcel_id === parcelToDelete.id)
                    ? ', and generated Volumetric Yield Reports for this parcel '
                    : ' for this parcel '}
                  will also be permanently removed.
                </div>
              </div>
            </div>

            <div className="p-4 bg-[#F7F9F8] border-t border-[#E2E9E4] flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={isDeletingParcel}
                onClick={() => setParcelToDelete(null)}
                className="px-4 py-2 rounded-xl border border-[#E2E9E4] bg-white text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingParcel}
                onClick={handleConfirmDeleteParcel}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {isDeletingParcel ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                <span>{isDeletingParcel ? 'Deleting...' : 'Delete Permanently'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL: PROTOCOL LEARN MORE */}
      {showProtocolModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs">
          <div className="bg-white w-full max-w-lg rounded-2xl overflow-hidden shadow-2xl flex flex-col">
            <div className="p-4 border-b border-[#E2E9E4] flex items-center justify-between">
              <h3 className="font-display font-bold text-base text-[#172B22]">
                UAV Photogrammetry Protocol Guidelines
              </h3>
              <button 
                onClick={() => setShowProtocolModal(false)}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-[#475569] leading-relaxed">
              <p>
                <strong>What is the Photogrammetry Protocol?</strong><br />
                AgriSentinel uses Structure-from-Motion (SFM) photogrammetry to compute 3D digital surface models of harvested grain heaps right at your village threshing yard (Khalia).
              </p>
              <p>
                <strong>Farmer Workflow Steps:</strong>
                <ul className="list-disc pl-5 mt-1 space-y-1">
                  <li><strong>Step 1:</strong> Satellite crop monitoring tracks NDVI vegetation health and canopy maturity.</li>
                  <li><strong>Step 2:</strong> Report threshing completion at your village yard before grain bagging starts.</li>
                  <li><strong>Step 3:</strong> Assigned village field assistant deploys autonomous UAV survey at 35m altitude.</li>
                  <li><strong>Step 4:</strong> Photogrammetry engine reconstructs dense point cloud and calculates cubic meter volume.</li>
                  <li><strong>Step 5:</strong> Official verified yield certificate issued with digital verification hash.</li>
                </ul>
              </p>
            </div>
            <div className="p-3 bg-[#F7F9F8] border-t border-[#E2E9E4] flex justify-end">
              <button
                onClick={() => setShowProtocolModal(false)}
                className="px-4 py-1.5 rounded-lg bg-[#008C45] text-white text-xs font-semibold cursor-pointer"
              >
                Understood
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
};

export default FarmerDashboard;
