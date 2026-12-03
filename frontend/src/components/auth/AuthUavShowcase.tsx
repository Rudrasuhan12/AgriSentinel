import React, { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import { 
  Compass,
  ShieldCheck,
  CheckCircle2,
  Plane
} from 'lucide-react';

export const AuthUavShowcase: React.FC = () => {
  // Live dynamic telemetry simulation
  const [alt, setAlt] = useState(35.2);

  useEffect(() => {
    const interval = setInterval(() => {
      setAlt(Number((35.0 + Math.random() * 0.6).toFixed(1)));
    }, 2800);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="flex flex-col justify-center max-w-[500px] w-full">
      
      {/* Aerial UAV Imagery Card with Clean Geospatial HUD */}
      <div className="relative w-full rounded-2xl overflow-hidden border border-gray-200/90 shadow-lg hover:shadow-xl transition-all duration-300 aspect-[16/9] max-h-[205px] xl:max-h-[225px] bg-slate-900 group cursor-default">
        
        {/* Drone Aerial Imagery with Slow Subtle Zoom */}
        <motion.img 
          src="https://images.unsplash.com/photo-1500382017468-9049fed747ef?q=80&w=1200&auto=format&fit=crop" 
          alt="Agricultural field surveyed by UAV" 
          animate={{ scale: [1, 1.03, 1] }}
          transition={{ duration: 18, repeat: Infinity, ease: "easeInOut" }}
          className="w-full h-full object-cover object-center filter saturate-[0.95] contrast-[1.05] group-hover:scale-105 transition-transform duration-700"
        />
        
        {/* Atmospheric Vignette Overlay */}
        <div className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/15 to-black/35 pointer-events-none" />

        {/* Subtle Photogrammetry Scanline */}
        <motion.div 
          animate={{ 
            top: ['12%', '86%', '12%'],
            opacity: [0.35, 0.7, 0.35]
          }}
          transition={{ 
            duration: 5.5, 
            repeat: Infinity, 
            ease: "easeInOut" 
          }}
          className="absolute left-0 right-0 h-[1.5px] bg-gradient-to-r from-transparent via-[#00E676] to-transparent shadow-[0_0_8px_#00E676] pointer-events-none z-10"
        />

        {/* Top-Left Parcel Pill */}
        <div className="absolute top-3 left-3 px-2.5 py-1 rounded-md bg-black/75 backdrop-blur-md border border-white/15 text-white font-mono text-[10px] tracking-wider uppercase z-20 shadow-sm">
          <span className="text-gray-300 mr-1">PARCEL:</span>
          <span className="text-emerald-400 font-bold">OD-CUT-640-2536</span>
        </div>

        {/* Top-Right Compact Telemetry Pill */}
        <div className="absolute top-3 right-3 px-2.5 py-1 rounded-md bg-black/75 backdrop-blur-md border border-emerald-400/35 text-white font-mono text-[10px] flex items-center gap-1.5 z-20 shadow-sm">
          <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
          <span className="text-emerald-400 font-bold">UAV</span>
          <span className="text-slate-200">{alt}m • RTK</span>
        </div>

        {/* Clean SVG Geodesic Boundary Overlay */}
        <svg className="absolute inset-0 w-full h-full pointer-events-none z-15" viewBox="0 0 400 225">
          <motion.polygon
            points="95,62 295,55 322,165 110,170"
            fill="rgba(0, 140, 69, 0.16)"
            stroke="#00E676"
            strokeWidth="1.6"
            strokeDasharray="6,4"
            animate={{ 
              strokeDashoffset: [0, -20],
            }}
            transition={{ 
              duration: 3.5,
              repeat: Infinity,
              ease: "linear"
            }}
          />

          {[
            { cx: 95, cy: 62 },
            { cx: 295, cy: 55 },
            { cx: 322, cy: 165 },
            { cx: 110, cy: 170 },
          ].map((vertex, i) => (
            <circle
              key={i}
              cx={vertex.cx}
              cy={vertex.cy}
              r="3.5"
              fill="#FFFFFF"
              stroke="#008C45"
              strokeWidth="1.8"
            />
          ))}
        </svg>

        {/* Bottom Status Readout Strip */}
        <div className="absolute bottom-2.5 inset-x-3 px-2.5 py-1 rounded-md bg-black/75 backdrop-blur-md border border-white/15 text-white font-mono text-[10px] flex items-center justify-between z-20 shadow-sm">
          <div className="flex items-center gap-1.5 text-emerald-300">
            <Plane className="w-3 h-3" />
            <span>GRID SCAN: 1.84 ACRES</span>
          </div>
          <div className="text-gray-200 font-medium">
            GSD: 1.18 cm/px • EPSG:4326
          </div>
        </div>

      </div>

      {/* Institutional Eyebrow Badge */}
      <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200/90 text-[#008C45] text-[10px] font-mono font-bold uppercase tracking-wider mt-4 mb-2 w-fit shadow-2xs">
        <Compass className="w-3 h-3 text-[#008C45]" />
        <span>DIGITAL PUBLIC INFRASTRUCTURE FOR AGRICULTURE</span>
      </div>

      {/* Editorial Headline with Institutional DPI Inspiration */}
      <h1 className="text-2xl xl:text-[28px] font-display font-extrabold text-[#0f2e1e] leading-tight tracking-tight">
        Precision Agriculture Through <br className="hidden sm:inline" />
        <span className="bg-gradient-to-r from-[#008C45] via-[#00A86B] to-[#047857] bg-clip-text text-transparent">
          UAV & Geospatial Intelligence
        </span>
      </h1>

      {/* Platform Supporting Description */}
      <p className="text-xs sm:text-[13px] text-[#475569] leading-relaxed mt-2 max-w-lg font-normal">
        A foundational Digital Public Infrastructure linking Bhulekh cadastral land records, autonomous UAV aerial photogrammetry, AI-powered multispectral crop analytics, and 3D volumetric grain yield estimation.
      </p>

      {/* Three Core Capability Highlights Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mt-4 pt-3 border-t border-gray-200 text-xs text-[#334155] font-medium">
        <div className="flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-[#008C45] shrink-0" />
          <span className="text-[11px]">Cadastral PostGIS</span>
        </div>
        <div className="flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-[#008C45] shrink-0" />
          <span className="text-[11px]">Autonomous UAV</span>
        </div>
        <div className="flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-[#008C45] shrink-0" />
          <span className="text-[11px]">3D Yield Tonnage</span>
        </div>
      </div>

      {/* Institutional Compliance Indicators */}
      <div className="mt-2.5 text-[10px] font-mono text-gray-500 flex items-center gap-2">
        <ShieldCheck className="w-3.5 h-3.5 text-[#008C45]" />
        <span>DILRMP • LGD Odisha • OGC WFS • 256-Bit SSL</span>
      </div>

    </div>
  );
};
