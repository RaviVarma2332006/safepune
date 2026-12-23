/**
 * SafePune — Heatmap Page (Dense Heat Blobs like Image 1)
 * FILE: apps/web/app/(auth)/heatmap/page.tsx
 */

'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useMapContext } from '@/components/map/MapCanvas';

// ─────────────────────────────────────────────────────────────────────────────
// DENSE POINT CLUSTERS — each area generates many overlapping points
// to create thick heat blobs like the reference image
// ─────────────────────────────────────────────────────────────────────────────

interface HeatPoint { lat: number; lng: number; weight: number; }

type IncidentType = 'all' | 'harassment' | 'assault' | 'theft' | 'stalking';

interface AreaSeed {
  name:    string;
  lat:     number;
  lng:     number;
  // Risk per type (0-10) — higher = redder blob
  harassment: number;
  assault:    number;
  theft:      number;
  stalking:   number;
}

const AREA_SEEDS: AreaSeed[] = [
  // HIGH RISK — city core
  { name:'Budhwar Peth',    lat:18.5167, lng:73.8558, harassment:9, assault:8, theft:9, stalking:6 },
  { name:'Kasba Peth',      lat:18.5198, lng:73.8520, harassment:8, assault:7, theft:8, stalking:5 },
  { name:'Mandai',          lat:18.5156, lng:73.8534, harassment:8, assault:6, theft:9, stalking:4 },
  { name:'Shukrawar Peth',  lat:18.5134, lng:73.8501, harassment:7, assault:6, theft:8, stalking:5 },
  { name:'Swargate',        lat:18.5012, lng:73.8567, harassment:7, assault:6, theft:8, stalking:4 },
  { name:'Rasta Peth',      lat:18.5189, lng:73.8601, harassment:7, assault:5, theft:7, stalking:4 },
  // MEDIUM-HIGH
  { name:'FC Road',         lat:18.5189, lng:73.8401, harassment:6, assault:4, theft:6, stalking:7 },
  { name:'Deccan',          lat:18.5178, lng:73.8395, harassment:5, assault:3, theft:6, stalking:6 },
  { name:'Sadashiv Peth',   lat:18.5067, lng:73.8490, harassment:5, assault:3, theft:6, stalking:4 },
  { name:'Camp',            lat:18.5167, lng:73.8758, harassment:5, assault:4, theft:6, stalking:4 },
  { name:'Yerawada',        lat:18.5512, lng:73.8934, harassment:6, assault:5, theft:6, stalking:4 },
  { name:'Ghorpadi',        lat:18.5134, lng:73.8934, harassment:5, assault:4, theft:5, stalking:3 },
  { name:'Hadapsar',        lat:18.5089, lng:73.9234, harassment:5, assault:4, theft:6, stalking:3 },
  { name:'Mundhwa',         lat:18.5267, lng:73.9301, harassment:5, assault:4, theft:6, stalking:3 },
  { name:'Wanowrie',        lat:18.4812, lng:73.8934, harassment:4, assault:4, theft:5, stalking:3 },
  { name:'Bibwewadi',       lat:18.4712, lng:73.8601, harassment:4, assault:4, theft:5, stalking:3 },
  { name:'Katraj',          lat:18.4512, lng:73.8601, harassment:5, assault:4, theft:5, stalking:3 },
  { name:'Kondhwa',         lat:18.4734, lng:73.9012, harassment:4, assault:3, theft:5, stalking:3 },
  { name:'Shivajinagar',    lat:18.5308, lng:73.8474, harassment:4, assault:3, theft:5, stalking:4 },
  { name:'Koregaon Park',   lat:18.5362, lng:73.8939, harassment:3, assault:2, theft:4, stalking:5 },
  // LOW-MEDIUM
  { name:'Warje',           lat:18.4934, lng:73.8089, harassment:3, assault:2, theft:4, stalking:2 },
  { name:'Gokhalenagar',    lat:18.5178, lng:73.8278, harassment:3, assault:2, theft:4, stalking:3 },
  { name:'Dhanori',         lat:18.5934, lng:73.9012, harassment:3, assault:2, theft:4, stalking:2 },
  { name:'Viman Nagar',     lat:18.5679, lng:73.9145, harassment:3, assault:2, theft:4, stalking:3 },
  { name:'Khadki',          lat:18.5734, lng:73.8423, harassment:3, assault:2, theft:3, stalking:2 },
  // LOW / SAFE
  { name:'Kothrud',         lat:18.5074, lng:73.8077, harassment:2, assault:1, theft:3, stalking:2 },
  { name:'Pashan',          lat:18.5356, lng:73.8012, harassment:2, assault:1, theft:2, stalking:2 },
  { name:'Aundh',           lat:18.5601, lng:73.8078, harassment:2, assault:1, theft:2, stalking:2 },
  { name:'Baner',           lat:18.5601, lng:73.7878, harassment:2, assault:1, theft:2, stalking:2 },
  { name:'Magarpatta',      lat:18.5134, lng:73.9278, harassment:1, assault:1, theft:2, stalking:1 },
];

// Generate a dense cluster of points around a seed
function generateCluster(
  seed:     AreaSeed,
  type:     IncidentType,
  spread:   number = 0.018,
): HeatPoint[] {
  const weight = type === 'all'
    ? (seed.harassment + seed.assault + seed.theft + seed.stalking) / 4
    : seed[type];

  if (weight < 0.5) return [];

  const points: HeatPoint[] = [];
  // Number of points proportional to weight — more = thicker blob
  const count = Math.round(weight * 22);

  for (let i = 0; i < count; i++) {
    // Gaussian-like spread using Box-Muller
    const u1 = Math.random(), u2 = Math.random();
    const z0  = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
    const z1  = Math.sqrt(-2 * Math.log(u1)) * Math.sin(2 * Math.PI * u2);

    points.push({
      lat:    seed.lat + z0 * spread * 0.5,
      lng:    seed.lng + z1 * spread * 0.5,
      weight: weight * (0.7 + Math.random() * 0.5),
    });
  }

  // Always add a high-weight centre point
  points.push({ lat: seed.lat, lng: seed.lng, weight: weight * 1.5 });

  return points;
}

function buildHeatPoints(type: IncidentType): HeatPoint[] {
  return AREA_SEEDS.flatMap((seed) => generateCluster(seed, type));
}

// ─────────────────────────────────────────────────────────────────────────────
// GRADIENT — matches reference image (green→yellow→orange→red→dark red)
// ─────────────────────────────────────────────────────────────────────────────

const GRADIENT_ALL = [
  'rgba(0,0,0,0)',
  'rgba(0,255,128,0.6)',   // bright green — low density
  'rgba(100,255,50,0.75)',
  'rgba(255,255,0,0.85)',  // yellow — medium
  'rgba(255,165,0,0.9)',   // orange
  'rgba(255,50,0,1)',      // red
  'rgba(180,0,0,1)',       // dark red — peak
];

const GRADIENT_HARASSMENT = [
  'rgba(0,0,0,0)',
  'rgba(255,150,150,0.5)',
  'rgba(255,80,80,0.75)',
  'rgba(255,20,20,0.9)',
  'rgba(200,0,0,1)',
  'rgba(150,0,0,1)',
];

const GRADIENT_ASSAULT = [
  'rgba(0,0,0,0)',
  'rgba(200,0,50,0.5)',
  'rgba(200,0,50,0.75)',
  'rgba(180,0,0,0.9)',
  'rgba(140,0,0,1)',
  'rgba(100,0,0,1)',
];

const GRADIENT_THEFT = [
  'rgba(0,0,0,0)',
  'rgba(255,200,0,0.5)',
  'rgba(255,150,0,0.75)',
  'rgba(255,100,0,0.9)',
  'rgba(200,50,0,1)',
  'rgba(150,30,0,1)',
];

const GRADIENT_STALKING = [
  'rgba(0,0,0,0)',
  'rgba(180,0,255,0.5)',
  'rgba(150,0,220,0.75)',
  'rgba(120,0,180,0.9)',
  'rgba(90,0,150,1)',
  'rgba(60,0,120,1)',
];

function getGradient(type: IncidentType): string[] {
  switch (type) {
    case 'harassment': return GRADIENT_HARASSMENT;
    case 'assault':    return GRADIENT_ASSAULT;
    case 'theft':      return GRADIENT_THEFT;
    case 'stalking':   return GRADIENT_STALKING;
    default:           return GRADIENT_ALL;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// HEATMAP LAYER RENDERER
// ─────────────────────────────────────────────────────────────────────────────

interface HeatmapLayerProps {
  incidentType: IncidentType;
}

function HeatmapLayer({ incidentType }: HeatmapLayerProps) {
  const { map, google } = useMapContext();
  const layerRef        = useRef<google.maps.visualization.HeatmapLayer | null>(null);

  // Rebuild heatmap when type changes
  useEffect(() => {
    if (!google.maps.visualization?.HeatmapLayer) {
      console.error('[Heatmap] visualization library missing — check MapCanvas script URL');
      return;
    }

    const points   = buildHeatPoints(incidentType);
    const gradient = getGradient(incidentType);

    const data = points.map((p) =>
      new google.maps.visualization.WeightedLocation({
        location: new google.maps.LatLng(p.lat, p.lng),
        weight:   p.weight,
      })
    );

    if (layerRef.current) {
      // Update existing layer
      layerRef.current.setData(data);
      layerRef.current.setOptions({ gradient, radius: 45, opacity: 0.88, maxIntensity: 8 });
    } else {
      // Create new layer
      layerRef.current = new google.maps.visualization.HeatmapLayer({
        data,
        map,
        radius:       45,
        opacity:      0.88,
        gradient,
        dissipating:  true,
        maxIntensity: 8,
      });
    }

    return () => {
      if (layerRef.current) {
        layerRef.current.setMap(null);
        layerRef.current = null;
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [incidentType]);

  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// PAGE
// ─────────────────────────────────────────────────────────────────────────────

const TYPES = [
  { id: 'all'        as IncidentType, label: 'All incidents', emoji: '🗺️' },
  { id: 'harassment' as IncidentType, label: 'Harassment',    emoji: '⚠️' },
  { id: 'assault'    as IncidentType, label: 'Assault',       emoji: '🚨' },
  { id: 'theft'      as IncidentType, label: 'Theft',         emoji: '💼' },
  { id: 'stalking'   as IncidentType, label: 'Stalking',      emoji: '👁️' },
];

const TYPE_COLORS: Record<IncidentType, string> = {
  all:        '#FF6D00',
  harassment: '#FF1744',
  assault:    '#D50000',
  theft:      '#FFAB00',
  stalking:   '#AA00FF',
};

export default function HeatmapPage() {
  const router = useRouter();
  const [incidentType, setIncidentType] = useState<IncidentType>('all');

  let mapContextAvailable = false;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    useMapContext();
    mapContextAvailable = true;
  } catch { mapContextAvailable = false; }

  const activeColor = TYPE_COLORS[incidentType];
  const totalPoints = buildHeatPoints(incidentType).length;

  return (
    <>
      {/* Heatmap layer on map */}
      {mapContextAvailable && <HeatmapLayer incidentType={incidentType} />}

      {/* UI overlay */}
      <div className="pointer-events-auto absolute inset-x-0 top-0
        flex flex-col gap-2.5 p-3">

        {/* Header */}
        <div className="flex items-center gap-2">
          <button
            onClick={() => router.push('/dashboard')}
            aria-label="Back"
            className="w-10 h-10 rounded-2xl bg-[#0E1117]/90 backdrop-blur-md
              border border-white/20 flex items-center justify-center
              text-gray-300 hover:text-white transition-all shadow-xl flex-shrink-0"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
              strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
              className="w-4 h-4"><polyline points="15 18 9 12 15 6"/></svg>
          </button>

          <div className="flex-1 h-10 rounded-2xl bg-[#0E1117]/90
            backdrop-blur-md border border-white/20 shadow-xl
            flex items-center px-3 gap-2">
            <div className="w-2 h-2 rounded-full animate-pulse flex-shrink-0"
              style={{ background: activeColor }}/>
            <span className="text-sm font-semibold text-white">
              Crime Heatmap · Pune
            </span>
            <span className="ml-auto text-[10px] font-mono"
              style={{ color: activeColor }}>
              LIVE
            </span>
          </div>
        </div>

        {/* Type selector */}
        <div className="flex gap-2 overflow-x-auto pb-0.5 scrollbar-none">
          {TYPES.map((t) => {
            const color   = TYPE_COLORS[t.id];
            const active  = incidentType === t.id;
            return (
              <button
                key={t.id}
                onClick={() => setIncidentType(t.id)}
                aria-pressed={active}
                className="flex-shrink-0 flex items-center gap-1.5 px-3 h-9
                  rounded-full text-xs font-semibold border backdrop-blur-md
                  transition-all duration-200 shadow-lg"
                style={active ? {
                  background:   `${color}30`,
                  borderColor:  `${color}90`,
                  color,
                  boxShadow:    `0 0 12px ${color}40`,
                } : {
                  background:  'rgba(14,17,23,0.85)',
                  borderColor: 'rgba(255,255,255,0.12)',
                  color:       '#9CA3AF',
                }}
              >
                <span aria-hidden="true">{t.emoji}</span>
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Gradient legend — matches the heatmap colours */}
        <div className="bg-[#0E1117]/88 backdrop-blur-md border border-white/15
          rounded-2xl shadow-xl px-4 py-3 self-start min-w-[220px]">
          <p className="text-[10px] font-bold text-gray-500 uppercase
            tracking-widest mb-2">Incident density</p>

          {/* Gradient bar */}
          <div className="h-3 rounded-full mb-1.5" style={{
            background: incidentType === 'all'
              ? 'linear-gradient(90deg, #00FF80, #FFFF00, #FFA500, #FF3200, #B40000)'
              : incidentType === 'harassment'
              ? 'linear-gradient(90deg, #FF9696, #FF5050, #FF1414, #C80000, #960000)'
              : incidentType === 'assault'
              ? 'linear-gradient(90deg, #C80032, #C80000, #B40000, #8C0000, #640000)'
              : incidentType === 'theft'
              ? 'linear-gradient(90deg, #FFC800, #FF9600, #FF6400, #C83200, #961E00)'
              : 'linear-gradient(90deg, #B400FF, #9600DC, #7800B4, #5A008C, #3C0078)',
          }}/>
          <div className="flex justify-between">
            <span className="text-[9px] text-gray-600 font-mono">Low</span>
            <span className="text-[9px] text-gray-600 font-mono">High density</span>
          </div>

          {/* Area highlights */}
          <div className="mt-3 pt-2.5 border-t border-white/[0.06]">
            <p className="text-[9px] text-gray-600 mb-2 uppercase tracking-widest">
              Hotspots
            </p>
            {[
              { name: 'Budhwar Peth', risk: 'Very High' },
              { name: 'FC Road',      risk: 'High'      },
              { name: 'Swargate',     risk: 'High'      },
              { name: 'Kothrud',      risk: 'Low'       },
              { name: 'Aundh',        risk: 'Very Low'  },
            ].map(({ name, risk }) => {
              const rColor = risk.includes('Very High') ? '#FF1744'
                : risk === 'High'     ? '#FF6D00'
                : risk === 'Low'      ? '#1DE9B6'
                : '#00E676';
              return (
                <div key={name} className="flex items-center justify-between mb-1">
                  <span className="text-[10px] text-gray-400">{name}</span>
                  <span className="text-[10px] font-semibold"
                    style={{ color: rColor }}>{risk}</span>
                </div>
              );
            })}
          </div>

          <p className="text-[9px] text-gray-700 mt-2.5 leading-relaxed">
            Mock data · {totalPoints} weighted points
          </p>
        </div>
      </div>
    </>
  );
}