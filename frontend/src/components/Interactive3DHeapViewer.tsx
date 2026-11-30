import React, { useRef, useEffect, useState, useCallback } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { 
  Activity, 
  Play,
  Pause,
  Crop,
  CheckCircle2,
  AlertTriangle,
  Lock,
  Loader2,
  X,
  Undo2
} from 'lucide-react';

interface Interactive3DHeapViewerProps {
  height?: string;
  showControls?: boolean;
  reconstructionId?: string;
  meshGlbUrl?: string;
  topdownPreviewUrl?: string;
  jobStatus?: string; // QUEUED, SPARSE_SFM, DENSE_MVS, MESH_EXPORT, COMPLETED_UNSCALED, COMPLETED_SCALED, COMPLETED_VERIFIED, FAILED
  scaleStatus?: string; // UNSCALED, VALIDATED
  volumeM3?: number | null;
  massQuintals?: number | null;
  footprintAreaSqm?: number | null;
  peakHeightM?: number | null;
  onVolumeCalculated?: (result: any) => void;
}

export const Interactive3DHeapViewer: React.FC<Interactive3DHeapViewerProps> = ({ 
  height = '480px',
  showControls = true,
  reconstructionId,
  meshGlbUrl,
  topdownPreviewUrl,
  jobStatus = 'COMPLETED_UNSCALED',
  scaleStatus = 'UNSCALED',
  volumeM3 = null,
  massQuintals = null,
  footprintAreaSqm = null,
  peakHeightM = null,
  onVolumeCalculated
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const reqIdRef = useRef<number>(0);
  const modelGroupRef = useRef<THREE.Group | null>(null);

  // UI Interactive States
  const [viewMode, setViewMode] = useState<'hybrid' | 'points' | 'wireframe'>('hybrid');
  const [autoRotate, setAutoRotate] = useState<boolean>(true);
  const [isLoadingMesh, setIsLoadingMesh] = useState<boolean>(false);
  const [meshLoadError, setMeshLoadError] = useState<string | null>(null);

  // Manual ROI Selection Overlay State
  const [isDrawingROI, setIsDrawingROI] = useState<boolean>(false);
  const [roiPoints, setRoiPoints] = useState<{ x: number; y: number }[]>([]);
  const [isComputingVolume, setIsComputingVolume] = useState<boolean>(false);
  const [volumeError, setVolumeError] = useState<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  // Local metrics state
  const [currentVolume, setCurrentVolume] = useState<number | null>(volumeM3);
  const [currentMass, setCurrentMass] = useState<number | null>(massQuintals);
  const [currentStatus, setCurrentStatus] = useState<string>(jobStatus);

  useEffect(() => {
    setCurrentVolume(volumeM3);
    setCurrentMass(massQuintals);
    setCurrentStatus(jobStatus);
  }, [volumeM3, massQuintals, jobStatus]);

  // Mouse interaction state
  const isDraggingRef = useRef(false);
  const previousMousePositionRef = useRef({ x: 0, y: 0 });
  const sphericalRef = useRef({ radius: 8, theta: Math.PI / 4, phi: Math.PI / 3.2 });

  const updateCameraPosition = useCallback(() => {
    if (!cameraRef.current) return;
    const { radius, theta, phi } = sphericalRef.current;
    cameraRef.current.position.x = radius * Math.sin(phi) * Math.sin(theta);
    cameraRef.current.position.y = radius * Math.cos(phi);
    cameraRef.current.position.z = radius * Math.sin(phi) * Math.cos(theta);
    cameraRef.current.lookAt(0, 0.4, 0);
  }, []);

  const resetView = () => {
    sphericalRef.current = { radius: 8, theta: Math.PI / 4, phi: Math.PI / 3.2 };
    updateCameraPosition();
    setAutoRotate(true);
  };

  // 1. Initialize Scene & Renderer
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = container.clientWidth;
    const heightPx = container.clientHeight;

    const scene = new THREE.Scene();
    sceneRef.current = scene;
    scene.fog = new THREE.FogExp2(0x0a0d0c, 0.06);

    const camera = new THREE.PerspectiveCamera(45, width / heightPx, 0.1, 100);
    cameraRef.current = camera;
    updateCameraPosition();

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    rendererRef.current = renderer;
    renderer.setSize(width, heightPx);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = false;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const modelGroup = new THREE.Group();
    modelGroupRef.current = modelGroup;
    scene.add(modelGroup);

    // Lights
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.8);
    scene.add(ambientLight);

    const dirLight = new THREE.DirectionalLight(0xb8ee3b, 1.2);
    dirLight.position.set(5, 10, 7);
    scene.add(dirLight);

    const fillLight = new THREE.DirectionalLight(0x34d399, 0.6);
    fillLight.position.set(-5, 6, -5);
    scene.add(fillLight);

    // Ground Datum Plane Grid
    const gridHelper = new THREE.GridHelper(10, 20, 0xb8ee3b, 0x1c3829);
    gridHelper.position.y = 0;
    scene.add(gridHelper);

    // Ground circular bounding ring
    const ringGeo = new THREE.RingGeometry(2.35, 2.4, 64);
    const ringMat = new THREE.MeshBasicMaterial({ 
      color: 0xb8ee3b, 
      side: THREE.DoubleSide, 
      transparent: true, 
      opacity: 0.35 
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.rotation.x = Math.PI / 2;
    ringMesh.position.y = 0.005;
    scene.add(ringMesh);

    // Animation Loop
    const clock = new THREE.Clock();
    const animate = () => {
      reqIdRef.current = requestAnimationFrame(animate);
      const delta = clock.getDelta();

      if (autoRotate && !isDraggingRef.current) {
        sphericalRef.current.theta += delta * 0.22;
        updateCameraPosition();
      }

      renderer.render(scene, camera);
    };
    animate();

    // Mouse controls
    const onMouseDown = (e: MouseEvent) => {
      isDraggingRef.current = true;
      previousMousePositionRef.current = { x: e.clientX, y: e.clientY };
    };

    const onMouseMove = (e: MouseEvent) => {
      if (!isDraggingRef.current) return;
      const deltaX = e.clientX - previousMousePositionRef.current.x;
      const deltaY = e.clientY - previousMousePositionRef.current.y;

      sphericalRef.current.theta -= deltaX * 0.007;
      sphericalRef.current.phi = Math.max(
        0.1,
        Math.min(Math.PI / 2 - 0.05, sphericalRef.current.phi - deltaY * 0.007)
      );

      previousMousePositionRef.current = { x: e.clientX, y: e.clientY };
      updateCameraPosition();
    };

    const onMouseUp = () => {
      isDraggingRef.current = false;
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      sphericalRef.current.radius = Math.max(
        3,
        Math.min(18, sphericalRef.current.radius + e.deltaY * 0.008)
      );
      updateCameraPosition();
    };

    const domElement = renderer.domElement;
    domElement.addEventListener('mousedown', onMouseDown);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
    domElement.addEventListener('wheel', onWheel, { passive: false });

    const handleResize = () => {
      if (!container || !camera || !renderer) return;
      const newW = container.clientWidth;
      const newH = container.clientHeight;
      camera.aspect = newW / newH;
      camera.updateProjectionMatrix();
      renderer.setSize(newW, newH);
    };
    window.addEventListener('resize', handleResize);

    return () => {
      cancelAnimationFrame(reqIdRef.current);
      window.removeEventListener('resize', handleResize);
      domElement.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
      domElement.removeEventListener('wheel', onWheel);
      renderer.dispose();
      ringGeo.dispose();
      ringMat.dispose();
    };
  }, [updateCameraPosition]);

  // 2. Load Real Reconstructed GLB Model
  useEffect(() => {
    if (!modelGroupRef.current) return;
    const group = modelGroupRef.current;

    // Clear previous objects
    while (group.children.length > 0) {
      const obj = group.children[0];
      group.remove(obj);
    }

    if (!meshGlbUrl) {
      setIsLoadingMesh(false);
      return;
    }

    setIsLoadingMesh(true);
    setMeshLoadError(null);

    const loader = new GLTFLoader();
    loader.load(
      meshGlbUrl,
      (gltf) => {
        setIsLoadingMesh(false);
        const loadedModel = gltf.scene;

        // Compute Bounding Box to Center Model at origin & ground plane
        const box = new THREE.Box3().setFromObject(loadedModel);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());

        loadedModel.position.x = -center.x;
        loadedModel.position.y = -box.min.y; // Sit on ground plane y = 0
        loadedModel.position.z = -center.z;

        // Auto-frame camera based on model size
        const maxDim = Math.max(size.x, size.y, size.z);
        sphericalRef.current.radius = Math.max(5, maxDim * 2.2);
        updateCameraPosition();

        // Traverse meshes to configure materials & view modes
        loadedModel.traverse((child) => {
          if ((child as THREE.Mesh).isMesh) {
            const mesh = child as THREE.Mesh;
            mesh.castShadow = false;
            mesh.receiveShadow = false;

            if (viewMode === 'wireframe') {
              mesh.material = new THREE.MeshBasicMaterial({
                color: 0xb8ee3b,
                wireframe: true
              });
            } else if (viewMode === 'points') {
              // Convert geometry to points
              const ptsMat = new THREE.PointsMaterial({
                color: 0xb8ee3b,
                size: 0.04
              });
              const pts = new THREE.Points(mesh.geometry, ptsMat);
              pts.position.copy(mesh.position);
              group.add(pts);
              mesh.visible = false;
            } else {
              // Hybrid: Shaded with agricultural tint
              mesh.material = new THREE.MeshStandardMaterial({
                color: 0x2e5c3e,
                roughness: 0.65,
                metalness: 0.1,
                side: THREE.DoubleSide
              });
            }
          }
        });

        group.add(loadedModel);
      },
      undefined,
      (err) => {
        logger_warn: console.warn('GLTFLoader error:', err);
        setIsLoadingMesh(false);
        setMeshLoadError('Reconstructed mesh file could not be rendered.');
      }
    );
  }, [meshGlbUrl, viewMode, updateCameraPosition]);

  // 3. Interactive ROI Polygon Drawing Canvas Handler
  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!canvasRef.current) return;
    const rect = canvasRef.current.getBoundingClientRect();
    const x = Math.round(e.clientX - rect.left);
    const y = Math.round(e.clientY - rect.top);
    setRoiPoints((prev) => [...prev, { x, y }]);
  };

  const handleUndoPoint = () => {
    setRoiPoints((prev) => prev.slice(0, -1));
  };

  const handleClearROI = () => {
    setRoiPoints([]);
  };

  // Redraw canvas polygon whenever points change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    if (roiPoints.length === 0) return;

    // Draw lines
    ctx.strokeStyle = '#b8ee3b';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(roiPoints[0].x, roiPoints[0].y);
    for (let i = 1; i < roiPoints.length; i++) {
      ctx.lineTo(roiPoints[i].x, roiPoints[i].y);
    }
    if (roiPoints.length >= 3) {
      ctx.closePath();
      ctx.fillStyle = 'rgba(184, 238, 59, 0.25)';
      ctx.fill();
    }
    ctx.stroke();

    // Draw vertex handles
    roiPoints.forEach((pt, idx) => {
      ctx.fillStyle = idx === 0 ? '#10b981' : '#b8ee3b';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 1;
      ctx.stroke();
    });
  }, [roiPoints, isDrawingROI]);

  const handleSubmitROI = async () => {
    if (roiPoints.length < 3 || !reconstructionId) return;

    setIsComputingVolume(true);
    setVolumeError(null);

    try {
      const resp = await fetch(`/api/processing/reconstruction/${reconstructionId}/compute-volume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roi_polygon: roiPoints.map((p) => [p.x, p.y]),
          is_pixel_coords: true,
          bulk_density_kg_m3: 578.0,
          bulk_density_calibrated: true
        })
      });

      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.detail || 'Volume calculation failed');
      }

      setCurrentVolume(data.volume_cubic_meters);
      setCurrentMass(data.estimated_mass_quintals);
      setCurrentStatus('COMPLETED_VERIFIED');
      setIsDrawingROI(false);
      if (onVolumeCalculated) {
        onVolumeCalculated(data);
      }
    } catch (err: any) {
      setVolumeError(err.message || 'Volume calculation failed.');
    } finally {
      setIsComputingVolume(false);
    }
  };

  return (
    <div className="relative rounded-2xl overflow-hidden border border-gray-800 bg-slate-950 shadow-xl group select-none">
      
      {/* 3D Canvas Mount */}
      <div 
        ref={containerRef} 
        style={{ height }}
        className="w-full cursor-grab active:cursor-grabbing bg-radial from-slate-900 via-slate-950 to-slate-950" 
      />

      {/* Top Floating HUD: Telemetry & State Badges */}
      <div className="absolute top-4 left-4 right-4 flex items-center justify-between pointer-events-none z-10">
        <div className="glass-panel px-3 py-1.5 rounded-lg border border-lime-500/40 text-[11px] font-mono shadow-md backdrop-blur-md flex items-center gap-2 bg-slate-900/80">
          <Activity className="w-3.5 h-3.5 text-[#b8ee3b] animate-pulse" />
          <span className="text-gray-100 font-semibold">PHOTOGRAMMETRIC HEAP</span>
          <span className="text-gray-500">·</span>

          {currentStatus === 'COMPLETED_VERIFIED' && (
            <span className="text-[#b8ee3b] font-bold flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" /> VERIFIED DEM VOLUME
            </span>
          )}
          {currentStatus === 'COMPLETED_SCALED' && (
            <span className="text-emerald-400 font-semibold flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" /> METRIC SCALE VALIDATED
            </span>
          )}
          {currentStatus === 'COMPLETED_UNSCALED' && (
            <span className="text-amber-400 font-semibold flex items-center gap-1">
              <Lock className="w-3.5 h-3.5" /> UNSCALED 3D MESH (VOLUME LOCKED)
            </span>
          )}
          {currentStatus === 'FAILED' && (
            <span className="text-rose-400 font-bold flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5" /> RECONSTRUCTION FAILED
            </span>
          )}
          {['QUEUED', 'SPARSE_SFM', 'DENSE_MVS', 'MESH_EXPORT'].includes(currentStatus) && (
            <span className="text-cyan-400 font-semibold flex items-center gap-1">
              <Loader2 className="w-3.5 h-3.5 animate-spin" /> {currentStatus}
            </span>
          )}
        </div>

        {/* Top-Right: ROI Selector Button & Badges */}
        <div className="flex items-center gap-2 pointer-events-auto">
          {topdownPreviewUrl && (
            <button
              onClick={() => setIsDrawingROI(!isDrawingROI)}
              className={`px-3 py-1.5 rounded-lg text-xs font-mono font-bold flex items-center gap-1.5 transition-all shadow-md ${
                isDrawingROI
                  ? 'bg-rose-500 text-white'
                  : 'bg-[#b8ee3b] text-slate-950 hover:bg-[#a3db2e]'
              }`}
            >
              <Crop className="w-3.5 h-3.5" />
              {isDrawingROI ? 'Close Boundary Tool' : 'Select Heap Boundary'}
            </button>
          )}

          <div className="hidden sm:flex glass-panel px-3 py-1.5 rounded-lg border border-gray-800 text-[10px] font-mono text-gray-300 gap-3 bg-slate-900/80">
            <span>SCALE: <strong className={scaleStatus === 'VALIDATED' ? 'text-[#b8ee3b]' : 'text-amber-400'}>{scaleStatus}</strong></span>
            <span>FOOTPRINT: <strong className="text-gray-100">{footprintAreaSqm ? `${footprintAreaSqm} m²` : '—'}</strong></span>
            <span>PEAK: <strong className="text-emerald-400">{peakHeightM ? `${peakHeightM} m` : '—'}</strong></span>
          </div>
        </div>
      </div>

      {/* Manual ROI Drawing Modal Overlay */}
      {isDrawingROI && topdownPreviewUrl && (
        <div className="absolute inset-0 bg-slate-950/90 backdrop-blur-md z-30 p-4 flex flex-col items-center justify-center">
          <div className="w-full max-w-lg bg-slate-900 border border-gray-800 rounded-xl overflow-hidden shadow-2xl flex flex-col">
            
            {/* Modal Header */}
            <div className="px-4 py-2.5 border-b border-gray-800 flex items-center justify-between text-xs font-mono">
              <div className="flex items-center gap-2">
                <Crop className="w-4 h-4 text-[#b8ee3b]" />
                <span className="font-bold text-gray-100 uppercase">Draw Heap Footprint Boundary</span>
              </div>
              <button 
                onClick={() => setIsDrawingROI(false)}
                className="text-gray-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Top-Down Preview Canvas */}
            <div className="relative w-full aspect-square bg-slate-950 cursor-crosshair overflow-hidden">
              <img 
                src={topdownPreviewUrl} 
                alt="Top-down orthometric preview"
                className="absolute inset-0 w-full h-full object-contain pointer-events-none"
              />
              <canvas
                ref={canvasRef}
                width={500}
                height={500}
                onClick={handleCanvasClick}
                className="absolute inset-0 w-full h-full"
              />
            </div>

            {/* Modal Controls */}
            <div className="p-3 bg-slate-900 border-t border-gray-800 flex items-center justify-between text-xs font-mono">
              <div className="flex items-center gap-2">
                <span className="text-gray-400">Vertices: <strong className="text-[#b8ee3b]">{roiPoints.length}</strong></span>
                <button
                  onClick={handleUndoPoint}
                  disabled={roiPoints.length === 0}
                  className="px-2 py-1 rounded bg-slate-800 text-gray-300 hover:text-white disabled:opacity-40 flex items-center gap-1"
                >
                  <Undo2 className="w-3 h-3" /> Undo
                </button>
                <button
                  onClick={handleClearROI}
                  disabled={roiPoints.length === 0}
                  className="px-2 py-1 rounded bg-slate-800 text-gray-300 hover:text-white disabled:opacity-40"
                >
                  Clear
                </button>
              </div>

              <button
                onClick={handleSubmitROI}
                disabled={roiPoints.length < 3 || isComputingVolume}
                className="px-3.5 py-1.5 rounded-lg bg-[#b8ee3b] text-slate-950 font-bold hover:bg-[#a3db2e] disabled:opacity-40 flex items-center gap-1.5 shadow-md"
              >
                {isComputingVolume && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Calculate Verified Volume
              </button>
            </div>

            {volumeError && (
              <div className="p-2.5 bg-rose-950/80 border-t border-rose-800/80 text-rose-300 text-xs font-mono">
                {volumeError}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Bottom Floating Overlay: Verified Volume & Mass Readout */}
      <div className="absolute bottom-16 sm:bottom-4 left-4 pointer-events-none z-10">
        <div className="glass-panel p-3.5 rounded-xl border border-gray-800 text-xs font-mono max-w-xs shadow-xl bg-slate-900/80 backdrop-blur-md">
          <div className="text-[10px] uppercase text-gray-400 tracking-wider">
            {currentStatus === 'COMPLETED_VERIFIED' ? 'Verified Photogrammetric Volume' : 'Reconstruction Volume Status'}
          </div>

          <div className="text-2xl font-bold text-gray-50 mt-0.5 flex items-baseline gap-1.5">
            {currentVolume !== null ? (
              <>
                {currentVolume.toFixed(2)} <span className="text-xs font-mono text-[#b8ee3b]">m³</span>
              </>
            ) : currentStatus === 'QUEUED' ? (
              <span className="text-sm text-cyan-400 font-semibold flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> Queued on Cloud GPU...
              </span>
            ) : currentStatus === 'SPARSE_SFM' ? (
              <span className="text-sm text-emerald-400 font-semibold flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> SfM Triangulation...
              </span>
            ) : currentStatus === 'DENSE_MVS' || currentStatus === 'MESH_EXPORT' ? (
              <span className="text-sm text-emerald-400 font-semibold flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" /> 3D Surface Meshing...
              </span>
            ) : currentStatus === 'FAILED' ? (
              <span className="text-sm text-rose-400 font-semibold">Processing Failed</span>
            ) : (
              <span className="text-base text-amber-400 font-semibold">Withheld (Uncalibrated)</span>
            )}
          </div>

          <div className="flex items-center gap-2 text-[10px] text-gray-400 mt-1.5">
            {currentMass !== null ? (
              <span>Mass: <strong className="text-emerald-400">{currentMass.toFixed(1)} Q</strong></span>
            ) : ['QUEUED', 'SPARSE_SFM', 'DENSE_MVS', 'MESH_EXPORT'].includes(currentStatus) ? (
              <span>Mass: <strong className="text-cyan-400">Processing in Cloud...</strong></span>
            ) : (
              <span>Mass: <strong className="text-gray-500">Uncalibrated</strong></span>
            )}
            <span>·</span>
            <span>RANSAC Base Ring</span>
          </div>
        </div>
      </div>

      {/* Floating Controls Bar */}
      {showControls && (
        <div className="absolute bottom-4 right-4 flex items-center gap-2 z-20">
          
          {/* Mode Switcher */}
          <div className="glass-panel p-1 rounded-lg border border-gray-800 flex items-center gap-1 shadow-lg bg-slate-900/80">
            <button
              onClick={() => setViewMode('hybrid')}
              className={`px-2.5 py-1 rounded text-[10px] font-mono uppercase transition-colors ${
                viewMode === 'hybrid'
                  ? 'bg-slate-800 text-[#b8ee3b] font-semibold border border-lime-500/30'
                  : 'text-gray-400 hover:text-gray-200'
              }`}
            >
              Hybrid
            </button>
            <button
              onClick={() => setViewMode('points')}
              className={`px-2.5 py-1 rounded text-[10px] font-mono uppercase transition-colors ${
                viewMode === 'points'
                  ? 'bg-slate-800 text-[#b8ee3b] font-semibold border border-lime-500/30'
                  : 'text-gray-400 hover:text-gray-200'
              }`}
            >
              Points
            </button>
            <button
              onClick={() => setViewMode('wireframe')}
              className={`px-2.5 py-1 rounded text-[10px] font-mono uppercase transition-colors ${
                viewMode === 'wireframe'
                  ? 'bg-slate-800 text-[#b8ee3b] font-semibold border border-lime-500/30'
                  : 'text-gray-400 hover:text-gray-200'
              }`}
            >
              Mesh
            </button>
          </div>

          {/* Auto Rotate Toggle */}
          <button
            onClick={() => setAutoRotate(!autoRotate)}
            title={autoRotate ? 'Pause Rotation' : 'Resume Rotation'}
            className="p-2 rounded-lg glass-panel border border-gray-800 text-gray-300 hover:text-[#b8ee3b] transition-colors shadow-lg bg-slate-900/80"
          >
            {autoRotate ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          </button>

          {/* Reset Camera View */}
          <button
            onClick={resetView}
            title="Reset Camera View"
            className="px-2.5 py-1.5 rounded-lg glass-panel border border-gray-800 text-[10px] font-mono text-gray-300 hover:text-[#b8ee3b] transition-colors shadow-lg bg-slate-900/80"
          >
            Reset
          </button>
        </div>
      )}

      {/* Loading Indicator */}
      {isLoadingMesh && (
        <div className="absolute inset-0 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center z-20 pointer-events-none">
          <div className="flex items-center gap-2 text-xs font-mono text-[#b8ee3b] bg-slate-900/90 px-4 py-2 rounded-xl border border-gray-800 shadow-xl">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span>Loading Reconstructed GLB Model...</span>
          </div>
        </div>
      )}

      {/* Mesh Load Error Indicator */}
      {meshLoadError && (
        <div className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 pointer-events-none">
          <div className="flex items-center gap-2 text-xs font-mono text-rose-300 bg-rose-950/90 px-3.5 py-1.5 rounded-lg border border-rose-800 shadow-lg">
            <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
            <span>{meshLoadError}</span>
          </div>
        </div>
      )}

    </div>
  );
};
