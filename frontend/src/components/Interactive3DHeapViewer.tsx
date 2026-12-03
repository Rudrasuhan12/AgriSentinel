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
import { api, resolveMediaUrl } from '../api/client';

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
  const [viewMode, setViewMode] = useState<'elevation' | 'harvest' | 'points' | 'wireframe'>('elevation');
  const viewModeRef = useRef<'elevation' | 'harvest' | 'points' | 'wireframe'>('elevation');
  const [autoRotate, setAutoRotate] = useState<boolean>(true);
  const autoRotateRef = useRef<boolean>(true);
  const loadedEntriesRef = useRef<{ mesh: THREE.Mesh; points: THREE.Points }[]>([]);
  const revealScaleRef = useRef<number>(1);
  const [isLoadingMesh, setIsLoadingMesh] = useState<boolean>(false);
  const [meshLoadError, setMeshLoadError] = useState<string | null>(null);

  useEffect(() => {
    autoRotateRef.current = autoRotate;
  }, [autoRotate]);

  useEffect(() => {
    viewModeRef.current = viewMode;
  }, [viewMode]);

  // Manual ROI Selection Overlay State
  const [isDrawingROI, setIsDrawingROI] = useState<boolean>(false);
  const [roiPoints, setRoiPoints] = useState<{ x: number; y: number }[]>([]);
  const [isComputingVolume, setIsComputingVolume] = useState<boolean>(false);
  const [volumeError, setVolumeError] = useState<string | null>(null);
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null);
  const [isImgLoaded, setIsImgLoaded] = useState<boolean>(false);
  const imgElementRef = useRef<HTMLImageElement | null>(null);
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

    // Bright 3-Point Studio Lighting
    const ambientLight = new THREE.AmbientLight(0xffffff, 1.4);
    scene.add(ambientLight);

    const keySunLight = new THREE.DirectionalLight(0xfffaed, 2.0);
    keySunLight.position.set(7, 14, 8);
    scene.add(keySunLight);

    const fillSkyLight = new THREE.DirectionalLight(0xbae6fd, 1.1);
    fillSkyLight.position.set(-7, 10, -6);
    scene.add(fillSkyLight);

    const groundBounce = new THREE.DirectionalLight(0xa7f3d0, 0.6);
    groundBounce.position.set(0, -5, 2);
    scene.add(groundBounce);

    // Ground Datum Plane Grid
    const gridHelper = new THREE.GridHelper(10, 20, 0x10b981, 0x334155);
    gridHelper.position.y = 0;
    scene.add(gridHelper);

    // Ground circular bounding ring
    const ringGeo = new THREE.RingGeometry(2.35, 2.4, 64);
    const ringMat = new THREE.MeshBasicMaterial({ 
      color: 0x10b981, 
      side: THREE.DoubleSide, 
      transparent: true, 
      opacity: 0.45 
    });
    const ringMesh = new THREE.Mesh(ringGeo, ringMat);
    ringMesh.rotation.x = Math.PI / 2;
    ringMesh.position.y = 0.005;
    scene.add(ringMesh);

    // Animation Loop
    const clock = new THREE.Clock();
    const animate = () => {
      reqIdRef.current = requestAnimationFrame(animate);
      const delta = Math.min(clock.getDelta(), 0.05);

      if (revealScaleRef.current < 1 && modelGroupRef.current) {
        revealScaleRef.current = Math.min(1, revealScaleRef.current + delta * 1.9);
        const eased = 1 - Math.pow(1 - revealScaleRef.current, 3);
        modelGroupRef.current.scale.set(1, Math.max(0.05, eased), 1);
      }

      if (autoRotateRef.current && !isDraggingRef.current) {
        sphericalRef.current.theta += delta * 0.28;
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

  const applyViewModeToEntries = useCallback((mode: 'elevation' | 'harvest' | 'points' | 'wireframe') => {
    for (const { mesh, points } of loadedEntriesRef.current) {
      if (mode === 'points') {
        mesh.visible = false;
        points.visible = true;
      } else {
        mesh.visible = true;
        points.visible = false;
        if (mode === 'wireframe') {
          mesh.material = new THREE.MeshBasicMaterial({
            color: 0xfacc15,
            wireframe: true,
          });
        } else if (mode === 'harvest') {
          mesh.material = new THREE.MeshStandardMaterial({
            color: 0xd97706,
            roughness: 0.45,
            metalness: 0.05,
            side: THREE.DoubleSide,
            flatShading: true,
          });
        } else {
          mesh.material = new THREE.MeshStandardMaterial({
            vertexColors: true,
            roughness: 0.4,
            metalness: 0.05,
            side: THREE.DoubleSide,
            flatShading: true,
          });
        }
      }
    }
  }, []);

  // 2. Load Real Reconstructed GLB Model once per meshGlbUrl
  useEffect(() => {
    if (!modelGroupRef.current) return;
    const group = modelGroupRef.current;

    // Clear previous objects
    loadedEntriesRef.current = [];
    while (group.children.length > 0) {
      const obj = group.children[0];
      group.remove(obj);
    }

    const resolvedMeshUrl = resolveMediaUrl(meshGlbUrl);
    if (!resolvedMeshUrl) {
      setIsLoadingMesh(false);
      return;
    }

    let cancelled = false;
    setIsLoadingMesh(true);
    setMeshLoadError(null);

    const loader = new GLTFLoader();
    loader.load(
      resolvedMeshUrl,
      (gltf) => {
        if (cancelled) return;
        setIsLoadingMesh(false);
        const loadedModel = gltf.scene;

        // Normalize model so it rests centered on Y=0 inside the green RANSAC datum ring
        const rawBox = new THREE.Box3().setFromObject(loadedModel);
        const rawSize = rawBox.getSize(new THREE.Vector3());
        const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z);

        if (maxDim > 0) {
          const targetSpan = 4.4;
          const scaleFactor = targetSpan / maxDim;
          loadedModel.scale.set(scaleFactor, scaleFactor, scaleFactor);
          loadedModel.updateMatrixWorld(true);

          const scaledBox = new THREE.Box3().setFromObject(loadedModel);
          const scaledCenter = scaledBox.getCenter(new THREE.Vector3());
          loadedModel.position.x = -scaledCenter.x;
          loadedModel.position.y = -scaledBox.min.y + 0.02;
          loadedModel.position.z = -scaledCenter.z;
          loadedModel.updateMatrixWorld(true);

          sphericalRef.current.radius = 7.2;
          sphericalRef.current.phi = Math.PI / 3.0;
          updateCameraPosition();
        }

        const meshesToProcess: THREE.Mesh[] = [];
        loadedModel.traverse((child) => {
          if ((child as THREE.Mesh).isMesh) {
            meshesToProcess.push(child as THREE.Mesh);
          }
        });

        const nextEntries: { mesh: THREE.Mesh; points: THREE.Points }[] = [];
        for (const mesh of meshesToProcess) {
          mesh.castShadow = false;
          mesh.receiveShadow = false;

          // Compute robust elevation vertex coloring (5th–95th percentile clamping avoids outlier flatness)
          const pos = mesh.geometry.attributes.position;
          if (pos && pos.count > 0) {
            const ys: number[] = new Array(pos.count);
            for (let i = 0; i < pos.count; i++) {
              ys[i] = pos.getY(i);
            }
            const sortedYs = [...ys].sort((a, b) => a - b);
            const minY = sortedYs[Math.floor(sortedYs.length * 0.05)] ?? sortedYs[0];
            const maxY = sortedYs[Math.floor(sortedYs.length * 0.95)] ?? sortedYs[sortedYs.length - 1];
            const heightRange = Math.max(0.0001, maxY - minY);

            const colors = new Float32Array(pos.count * 3);
            const colorBase = new THREE.Color(0x16a34a); // Ground emerald
            const colorMid = new THREE.Color(0xfacc15);  // Crop gold
            const colorPeak = new THREE.Color(0xf97316); // Apex orange
            const tempCol = new THREE.Color();

            for (let i = 0; i < pos.count; i++) {
              const t = Math.max(0, Math.min(1, (ys[i] - minY) / heightRange));
              if (t < 0.5) {
                tempCol.lerpColors(colorBase, colorMid, t / 0.5);
              } else {
                tempCol.lerpColors(colorMid, colorPeak, (t - 0.5) / 0.5);
              }
              colors[i * 3] = tempCol.r;
              colors[i * 3 + 1] = tempCol.g;
              colors[i * 3 + 2] = tempCol.b;
            }
            mesh.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
            mesh.geometry.computeVertexNormals();
          }

          // Create Points sibling inside the exact same parent transform as mesh so it stays centered inside the ring
          const ptsMat = new THREE.PointsMaterial({
            vertexColors: true,
            size: 0.055,
            sizeAttenuation: true,
          });
          const pts = new THREE.Points(mesh.geometry, ptsMat);
          pts.position.copy(mesh.position);
          pts.rotation.copy(mesh.rotation);
          pts.scale.copy(mesh.scale);
          pts.visible = false;
          (mesh.parent || loadedModel).add(pts);

          nextEntries.push({ mesh, points: pts });
        }

        loadedEntriesRef.current = nextEntries;
        revealScaleRef.current = 0.05;
        group.scale.set(1, 0.05, 1);
        group.add(loadedModel);
        applyViewModeToEntries(viewModeRef.current);
      },
      undefined,
      (err) => {
        if (cancelled) return;
        console.warn('GLTFLoader error for URL:', resolvedMeshUrl, err);
        setIsLoadingMesh(false);
        setMeshLoadError('Reconstructed mesh file could not be rendered.');
      }
    );

    return () => {
      cancelled = true;
    };
  }, [meshGlbUrl, updateCameraPosition]);

  // 2b. Instantly switch material / points visibility without re-fetching GLB
  useEffect(() => {
    applyViewModeToEntries(viewMode);
  }, [viewMode, applyViewModeToEntries]);

  // 3. Load High-Resolution Aerial Orthomosaic Image for ROI Boundary Tool
  useEffect(() => {
    const resolvedPreviewUrl = resolveMediaUrl(topdownPreviewUrl);
    if (!isDrawingROI || !resolvedPreviewUrl) {
      setIsImgLoaded(false);
      imgElementRef.current = null;
      setHoverPos(null);
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imgElementRef.current = img;
      setIsImgLoaded(true);
      if (canvasRef.current) {
        canvasRef.current.width = img.naturalWidth || 800;
        canvasRef.current.height = img.naturalHeight || 800;
      }
    };
    img.src = resolvedPreviewUrl;
  }, [isDrawingROI, topdownPreviewUrl]);

  // Interactive ROI Polygon Drawing Canvas Handlers
  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const clickX = Math.round((e.clientX - rect.left) * scaleX);
    const clickY = Math.round((e.clientY - rect.top) * scaleY);

    // If clicking close to starting point with >= 3 points, close and trigger volume calculation
    if (roiPoints.length >= 3) {
      const dist = Math.hypot(clickX - roiPoints[0].x, clickY - roiPoints[0].y);
      if (dist <= 18) {
        handleSubmitROI();
        return;
      }
    }

    setRoiPoints((prev) => [...prev, { x: clickX, y: clickY }]);
  };

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || roiPoints.length === 0) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const x = Math.round((e.clientX - rect.left) * scaleX);
    const y = Math.round((e.clientY - rect.top) * scaleY);
    setHoverPos({ x, y });
  };

  const handleCanvasMouseLeave = () => {
    setHoverPos(null);
  };

  const handleUndoPoint = () => {
    setRoiPoints((prev) => prev.slice(0, -1));
  };

  const handleClearROI = () => {
    setRoiPoints([]);
  };

  // Direct canvas render: Orthomosaic Base Layer + Polygon Boundary + Real-Time Guide Line
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // 1. Draw Orthomosaic Base Layer
    if (imgElementRef.current && isImgLoaded) {
      ctx.drawImage(imgElementRef.current, 0, 0, canvas.width, canvas.height);
    } else {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#94a3b8';
      ctx.font = '14px monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Loading Aerial Orthomosaic...', canvas.width / 2, canvas.height / 2);
      return;
    }

    if (roiPoints.length === 0) return;

    // 2. Draw Polygon Boundary Lines
    ctx.strokeStyle = '#b8ee3b';
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(roiPoints[0].x, roiPoints[0].y);
    for (let i = 1; i < roiPoints.length; i++) {
      ctx.lineTo(roiPoints[i].x, roiPoints[i].y);
    }

    // Active Cursor Guide Line connecting last point to cursor
    if (hoverPos && roiPoints.length >= 1) {
      ctx.stroke();
      ctx.beginPath();
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = '#38bdf8';
      ctx.moveTo(roiPoints[roiPoints.length - 1].x, roiPoints[roiPoints.length - 1].y);
      ctx.lineTo(hoverPos.x, hoverPos.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(roiPoints[0].x, roiPoints[0].y);
      for (let i = 1; i < roiPoints.length; i++) {
        ctx.lineTo(roiPoints[i].x, roiPoints[i].y);
      }
      ctx.strokeStyle = '#b8ee3b';
    }

    if (roiPoints.length >= 3) {
      ctx.closePath();
      ctx.fillStyle = 'rgba(184, 238, 59, 0.28)';
      ctx.fill();
    }
    ctx.stroke();

    // 3. Draw Vertex Handles
    roiPoints.forEach((pt, idx) => {
      const isStart = idx === 0;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, isStart ? 6 : 4.5, 0, Math.PI * 2);
      ctx.fillStyle = isStart ? '#10b981' : '#b8ee3b';
      ctx.fill();
      ctx.strokeStyle = '#000000';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      if (isStart && roiPoints.length >= 3) {
        // Draw pulsing halo ring around start vertex inviting closure
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, 11, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(16, 185, 129, 0.8)';
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    });
  }, [roiPoints, hoverPos, isImgLoaded, isDrawingROI]);

  const handleSubmitROI = async () => {
    if (roiPoints.length < 3 || !reconstructionId) return;

    setIsComputingVolume(true);
    setVolumeError(null);

    try {
      const data = await api.post<any>(
        `/api/processing/reconstruction/${reconstructionId}/compute-volume`,
        {
          roi_polygon: roiPoints.map((p) => [p.x, p.y]),
          is_pixel_coords: true,
          bulk_density_kg_m3: 578.0,
          bulk_density_calibrated: true
        }
      );

      setCurrentVolume(data.volume_cubic_meters);
      setCurrentMass(data.estimated_mass_quintals);
      setCurrentStatus('COMPLETED_VERIFIED');
      setIsDrawingROI(false);
      if (onVolumeCalculated) {
        onVolumeCalculated(data);
      }
    } catch (err: any) {
      setVolumeError(err.response?.data?.detail || err.message || 'Volume calculation failed.');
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

      {/* Elevation Color Map Legend */}
      <div className="absolute top-16 left-4 pointer-events-none z-10 hidden sm:flex flex-col gap-1 p-2 rounded-lg bg-slate-900/80 border border-gray-800 text-[9px] font-mono shadow-md backdrop-blur-xs">
        <div className="font-bold text-gray-300 uppercase tracking-wider mb-0.5">3D Elevation Key</div>
        <div className="flex items-center gap-1.5 text-orange-400">
          <div className="w-2.5 h-2.5 rounded-xs bg-[#f97316]" />
          <span>Heap Apex (Peak)</span>
        </div>
        <div className="flex items-center gap-1.5 text-yellow-300">
          <div className="w-2.5 h-2.5 rounded-xs bg-[#eab308]" />
          <span>Crop Mass (Slope)</span>
        </div>
        <div className="flex items-center gap-1.5 text-emerald-400">
          <div className="w-2.5 h-2.5 rounded-xs bg-[#16a34a]" />
          <span>Ground Plane (0 m)</span>
        </div>
      </div>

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
        <div className="absolute inset-0 bg-slate-950/90 backdrop-blur-md z-30 p-2 sm:p-4 flex flex-col items-center justify-center">
          <div className="w-full max-w-lg bg-slate-900 border border-gray-800 rounded-xl overflow-hidden shadow-2xl flex flex-col max-h-[92vh]">
            
            {/* Modal Header */}
            <div className="px-4 py-2.5 border-b border-gray-800 flex items-center justify-between text-xs font-mono">
              <div className="flex items-center gap-2">
                <Crop className="w-4 h-4 text-[#b8ee3b]" />
                <span className="font-bold text-gray-100 uppercase">Draw Heap Footprint Boundary</span>
                <span className="text-[10px] text-emerald-400 font-semibold bg-emerald-950/60 px-1.5 py-0.5 rounded border border-emerald-800/60 hidden sm:inline-block">1:1 Orthomosaic</span>
              </div>
              <button 
                onClick={() => setIsDrawingROI(false)}
                className="text-gray-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Instruction Bar */}
            <div className="px-3.5 py-1.5 bg-slate-950/70 border-b border-gray-800/70 text-[11px] font-mono text-gray-300 flex items-center justify-between">
              <span>Click along heap perimeter. Click <strong className="text-emerald-400">green start</strong> to close.</span>
            </div>

            {/* Top-Down Preview Direct Canvas */}
            <div className="relative w-full aspect-square bg-slate-950 cursor-crosshair overflow-hidden flex items-center justify-center">
              <canvas
                ref={canvasRef}
                onClick={handleCanvasClick}
                onMouseMove={handleCanvasMouseMove}
                onMouseLeave={handleCanvasMouseLeave}
                className="w-full h-full object-contain block"
              />
            </div>

            {/* Modal Controls */}
            <div className="p-3 bg-slate-900 border-t border-gray-800 flex items-center justify-between text-xs font-mono">
              <div className="flex items-center gap-2">
                <span className="text-gray-400">Vertices: <strong className="text-[#b8ee3b]">{roiPoints.length}</strong></span>
                <button
                  onClick={handleUndoPoint}
                  disabled={roiPoints.length === 0}
                  className="px-2.5 py-1 rounded bg-slate-800 text-gray-300 hover:text-white disabled:opacity-40 flex items-center gap-1 transition-colors"
                >
                  <Undo2 className="w-3 h-3" /> Undo
                </button>
                <button
                  onClick={handleClearROI}
                  disabled={roiPoints.length === 0}
                  className="px-2.5 py-1 rounded bg-slate-800 text-gray-300 hover:text-white disabled:opacity-40 transition-colors"
                >
                  Clear
                </button>
              </div>

              <button
                onClick={handleSubmitROI}
                disabled={roiPoints.length < 3 || isComputingVolume}
                className="px-3.5 py-1.5 rounded-lg bg-[#b8ee3b] text-slate-950 font-bold hover:bg-[#a3db2e] disabled:opacity-40 flex items-center gap-1.5 shadow-md transition-colors"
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
              onClick={() => setViewMode('elevation')}
              className={`px-2.5 py-1 rounded text-[10px] font-mono uppercase transition-colors ${
                viewMode === 'elevation'
                  ? 'bg-emerald-600 text-white font-bold shadow-xs'
                  : 'text-gray-400 hover:text-gray-200'
              }`}
            >
              Elevation
            </button>
            <button
              onClick={() => setViewMode('harvest')}
              className={`px-2.5 py-1 rounded text-[10px] font-mono uppercase transition-colors ${
                viewMode === 'harvest'
                  ? 'bg-amber-600 text-white font-bold shadow-xs'
                  : 'text-gray-400 hover:text-gray-200'
              }`}
            >
              Harvest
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
