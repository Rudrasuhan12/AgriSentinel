import React, { useState, useEffect } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { 
  Tractor, 
  Landmark, 
  CheckCircle2, 
  ArrowRight, 
  ArrowLeft, 
  ShieldCheck, 
  AlertCircle,
  Clock,
  Sparkles,
  Loader2,
  Globe
} from 'lucide-react';
import { useAuth, GoogleAuthPayload } from '../context/AuthContext';
import { AuthUavShowcase } from '../components/auth/AuthUavShowcase';
import { GoogleAuthModal, GoogleLogoSvg } from '../components/auth/GoogleAuthModal';

// Odisha Districts with Sample Blocks for Dependent Dropdowns
const ODISHA_LOCATIONS: Record<string, string[]> = {
  "Cuttack": ["Salepur", "Athagarh", "Banki", "Baramba", "Mahanga", "Niali", "Tangi-Choudwar"],
  "Puri": ["Pipili", "Delanga", "Gop", "Kakatpur", "Nimapada", "Satyabadi", "Brahmagiri"],
  "Balasore": ["Basta", "Jaleswar", "Remuna", "Soro", "Bahanaga", "Baliapal", "Simulia"],
  "Sambalpur": ["Dhankauda", "Maneswar", "Jujomura", "Rairakhol", "Kuchinda", "Bamra"],
  "Ganjam": ["Chhatrapur", "Aska", "Bhanjanagar", "Hinjilicut", "Polasara", "Purushottampur"],
  "Bhadrak": ["Bhadrak", "Basudevpur", "Bonth", "Chandbali", "Dhamnagar", "Tihidi"],
  "Bargarh": ["Attabira", "Barpali", "Bhatli", "Bheden", "Gaisilet", "Padampur"],
  "Koraput": ["Jeypore", "Koraput", "Kotpad", "Borigumma", "Semiliguda", "Pottangi"]
};

export const SignupPage: React.FC = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { registerFarmer, registerOfficial, googleLogin, googleRegister } = useAuth();

  const redirectState = location.state as {
    fromGoogleSignIn?: boolean;
    googleProfile?: {
      email: string;
      full_name: string;
      avatar_url?: string;
      google_id?: string;
    };
    notice?: string;
  } | undefined;

  const [googleProfile, setGoogleProfile] = useState<{
    email: string;
    full_name: string;
    avatar_url?: string;
    google_id?: string;
  } | null>(redirectState?.googleProfile || null);

  const [googleNotice, setGoogleNotice] = useState<string | null>(redirectState?.notice || null);
  const [isGoogleModalOpen, setIsGoogleModalOpen] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);

  // Role selection state: null | 'FARMER' | 'GOVERNMENT_OFFICIAL'
  const [selectedRole, setSelectedRole] = useState<'FARMER' | 'GOVERNMENT_OFFICIAL' | null>(null);

  // Farmer multi-step form state (1 to 4)
  const [farmerStep, setFarmerStep] = useState<number>(1);
  const [farmerData, setFarmerData] = useState({
    full_name: redirectState?.googleProfile?.full_name || '',
    mobile_number: '',
    email: redirectState?.googleProfile?.email || '',
    password: redirectState?.googleProfile ? 'GoogleAuth@2026' : '',
    confirm_password: redirectState?.googleProfile ? 'GoogleAuth@2026' : '',
    preferred_language: 'Odia',
    state: 'Odisha',
    district: 'Cuttack',
    sub_district: 'Salepur',
    village: '',
    gram_panchayat: '',
    pin_code: '',
    primary_crop: 'Paddy (Swarna)',
    land_ownership_type: 'Owner',
    approximate_land_area: 2.0,
    farming_category: 'Small',
    number_of_fields: 1,
    consent_terms: true,
    consent_privacy: true,
    consent_field_data: true,
    otp_code: '123456',
  });

  // Official access request form state
  const [officialData, setOfficialData] = useState({
    full_name: redirectState?.googleProfile?.full_name || '',
    official_email: redirectState?.googleProfile?.email || '',
    mobile_number: '',
    password: redirectState?.googleProfile ? 'GoogleAuth@2026' : '',
    department: 'Department of Agriculture & Farmers\' Empowerment',
    organization: 'Govt of Odisha',
    designation: 'Agricultural Officer (AO)',
    employee_id: '',
    requested_state: 'Odisha',
    requested_district: 'Cuttack',
    reason: '',
    invitation_code: '',
  });

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [officialSubmitted, setOfficialSubmitted] = useState(false);
  const [farmerSuccess, setFarmerSuccess] = useState(false);

  useEffect(() => {
    if (redirectState?.googleProfile) {
      setGoogleProfile(redirectState.googleProfile);
      setGoogleNotice(redirectState.notice || null);
      setFarmerData(prev => ({
        ...prev,
        full_name: redirectState.googleProfile?.full_name || prev.full_name,
        email: redirectState.googleProfile?.email || prev.email,
        password: prev.password || 'GoogleAuth@2026',
        confirm_password: prev.confirm_password || 'GoogleAuth@2026',
      }));
      setOfficialData(prev => ({
        ...prev,
        full_name: redirectState.googleProfile?.full_name || prev.full_name,
        official_email: redirectState.googleProfile?.email || prev.official_email,
        password: prev.password || 'GoogleAuth@2026',
      }));
    }
  }, [redirectState]);

  const handleGoogleSignupSelect = async (payload: GoogleAuthPayload) => {
    setGoogleLoading(true);
    setErrorMessage(null);
    try {
      const res = await googleLogin(payload);
      if (res.exists) {
        setErrorMessage(`An account already exists for ${res.email}. Redirecting to your dashboard...`);
        setTimeout(() => {
          if (res.role === 'FARMER') navigate('/farmer/dashboard');
          else if (res.role === 'GOVERNMENT_OFFICIAL') navigate('/government/dashboard');
          else if (res.role === 'ADMIN') navigate('/admin/dashboard');
          else navigate('/farmer/dashboard');
        }, 1200);
      } else {
        setGoogleProfile({
          email: res.email,
          full_name: res.name || payload.name || '',
          avatar_url: res.avatar_url || payload.avatar_url,
          google_id: res.google_id || payload.google_id,
        });
        setFarmerData(prev => ({
          ...prev,
          full_name: res.name || payload.name || prev.full_name,
          email: res.email,
          password: prev.password || 'GoogleAuth@2026',
          confirm_password: prev.confirm_password || 'GoogleAuth@2026',
        }));
        setOfficialData(prev => ({
          ...prev,
          full_name: res.name || payload.name || prev.full_name,
          official_email: res.email,
          password: prev.password || 'GoogleAuth@2026',
        }));
        setGoogleNotice(`Verified Google account: ${res.email}. Select your role to complete setup.`);
        setIsGoogleModalOpen(false);
      }
    } catch (err: any) {
      setErrorMessage(err.message || "Failed to initialize Google signup.");
    } finally {
      setGoogleLoading(false);
    }
  };

  // Handle Farmer Registration Submission
  const handleFarmerSubmit = async () => {
    setErrorMessage(null);
    if (!farmerData.consent_terms || !farmerData.consent_privacy || !farmerData.consent_field_data) {
      setErrorMessage("Please accept the terms, privacy notice, and field data consent to proceed.");
      return;
    }

    setIsSubmitting(true);
    try {
      if (googleProfile) {
        await googleRegister({
          email: googleProfile.email,
          full_name: farmerData.full_name,
          google_id: googleProfile.google_id,
          avatar_url: googleProfile.avatar_url,
          role: 'FARMER',
          mobile_number: farmerData.mobile_number,
          password: farmerData.password || 'GoogleAuth@2026',
          preferred_language: farmerData.preferred_language,
          state: farmerData.state,
          district: farmerData.district,
          sub_district: farmerData.sub_district,
          village: farmerData.village,
          gram_panchayat: farmerData.gram_panchayat || undefined,
          pin_code: farmerData.pin_code,
          primary_crop: farmerData.primary_crop,
          land_ownership_type: farmerData.land_ownership_type,
          approximate_land_area: parseFloat(farmerData.approximate_land_area.toString()),
          farming_category: farmerData.farming_category,
          number_of_fields: parseInt(farmerData.number_of_fields.toString(), 10),
          consent_terms: farmerData.consent_terms,
          consent_privacy: farmerData.consent_privacy,
          consent_field_data: farmerData.consent_field_data,
        });
      } else {
        await registerFarmer({
          full_name: farmerData.full_name,
          mobile_number: farmerData.mobile_number,
          email: farmerData.email || undefined,
          password: farmerData.password,
          preferred_language: farmerData.preferred_language,
          state: farmerData.state,
          district: farmerData.district,
          sub_district: farmerData.sub_district,
          village: farmerData.village,
          gram_panchayat: farmerData.gram_panchayat || undefined,
          pin_code: farmerData.pin_code,
          primary_crop: farmerData.primary_crop,
          land_ownership_type: farmerData.land_ownership_type,
          approximate_land_area: parseFloat(farmerData.approximate_land_area.toString()),
          farming_category: farmerData.farming_category,
          number_of_fields: parseInt(farmerData.number_of_fields.toString(), 10),
          consent_terms: farmerData.consent_terms,
          consent_privacy: farmerData.consent_privacy,
          consent_field_data: farmerData.consent_field_data,
        });
      }

      setFarmerSuccess(true);
      setTimeout(() => {
        navigate('/farmer/dashboard');
      }, 2200);
    } catch (err: any) {
      setErrorMessage(err.message || "Failed to create farmer account.");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Handle Official Access Request Submission
  const handleOfficialSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    if (officialData.reason.length < 10) {
      setErrorMessage("Please provide a detailed justification for official access (at least 10 characters).");
      return;
    }

    setIsSubmitting(true);
    try {
      if (googleProfile) {
        await googleRegister({
          email: googleProfile.email,
          full_name: officialData.full_name,
          google_id: googleProfile.google_id,
          avatar_url: googleProfile.avatar_url,
          role: 'GOVERNMENT_OFFICIAL',
          mobile_number: officialData.mobile_number,
          password: officialData.password || 'GoogleAuth@2026',
          department: officialData.department,
          organization: officialData.organization,
          designation: officialData.designation,
          employee_id: officialData.employee_id,
          requested_state: officialData.requested_state,
          requested_district: officialData.requested_district,
          reason: officialData.reason,
          invitation_code: officialData.invitation_code,
        });
      } else {
        await registerOfficial(officialData);
      }
      setOfficialSubmitted(true);
    } catch (err: any) {
      setErrorMessage(err.message || "Failed to submit official access request.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-dvh lg:h-dvh [@media(max-height:600px)]:h-auto w-full flex flex-col justify-between bg-[#F8FAFC] text-[#0f172a] relative select-none lg:overflow-hidden [@media(max-height:600px)]:overflow-y-auto">
      
      {/* 1. Institutional Utility Bar (AgriStack Inspiration) */}
      <div className="bg-[#0f2e1e] text-white text-[11px] font-mono py-1 px-4 sm:px-8 border-b border-[#1b432e] z-20 shrink-0">
        <div className="max-w-6xl mx-auto flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-3">
            <span className="font-semibold text-emerald-400 tracking-wider uppercase">
              DIGITAL AGRICULTURE MISSION
            </span>
            <span className="hidden sm:inline text-white/40">•</span>
            <span className="hidden sm:inline text-white/80">
              Digital Public Infrastructure for Agriculture
            </span>
          </div>

          <div className="flex items-center gap-4 text-xs font-sans text-white/80">
            <div className="flex items-center gap-1.5 text-white/90">
              <Globe className="w-3.5 h-3.5 text-emerald-400" />
              <span>English / ଓଡ଼ିଆ</span>
            </div>
            <span className="text-white/40">•</span>
            <span className="flex items-center gap-1.5 text-emerald-400 font-mono text-[11px]">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              <span>Session Secure</span>
            </span>
          </div>
        </div>
      </div>

      {/* 2. Top Header Navigation Bar */}
      <header className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-2.5 flex items-center justify-between z-10 shrink-0">
        <Link to="/" className="flex items-center gap-2.5 group focus:outline-none">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#008C45] to-[#005c2d] flex items-center justify-center text-white shadow-md shadow-[#008C45]/20 group-hover:scale-105 transition-transform">
            <span className="font-mono font-bold text-xs tracking-tight">AS</span>
          </div>
          <div className="flex flex-col">
            <div className="flex items-center gap-2">
              <span className="font-display font-extrabold text-lg sm:text-xl text-[#0f2e1e] tracking-tight">
                Agri<span className="text-[#008C45]">Sentinel</span>
              </span>
              <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-[#E6F4EA] text-[#008C45] border border-[#B7E1CD]">
                DPI-REGISTRY
              </span>
            </div>
            <span className="text-[10px] text-[#64748b] tracking-wider uppercase font-medium -mt-0.5">
              Agricultural Onboarding & Registry
            </span>
          </div>
        </Link>

        {/* Back to Platform Link */}
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border border-gray-300 bg-white hover:bg-gray-50 text-[#0f2e1e] hover:text-[#008C45] text-xs font-semibold shadow-2xs transition-all cursor-pointer"
        >
          <ArrowLeft className="w-3.5 h-3.5 text-[#64748b]" />
          <span>Back to Platform</span>
        </Link>
      </header>

      {/* 3. Main Two-Column Layout */}
      <main className="flex-1 min-h-0 w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 flex items-center justify-center z-10 py-2 lg:py-3">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
          
          {/* LEFT SECTION (7 cols): Institutional DPI & UAV Showcase */}
          <div className="lg:col-span-7 flex flex-col justify-center items-start">
            <AuthUavShowcase />
          </div>

          {/* RIGHT SECTION (5 cols): Clean White Registration Card */}
          <div className="lg:col-span-5 flex justify-center lg:justify-end w-full">
            <div className="w-full max-w-[460px] bg-white border border-gray-200/90 rounded-2xl p-4 sm:p-5 shadow-xl shadow-slate-200/60 relative flex flex-col lg:max-h-[calc(100dvh-132px)] overflow-y-auto">
              
              {/* Error Banner */}
              {errorMessage && (
                <div className="mb-3.5 p-2.5 rounded-xl bg-red-50 border border-red-200 flex items-start gap-2 text-xs text-red-700 animate-in fade-in">
                  <AlertCircle className="w-4 h-4 text-red-500 shrink-0 mt-0.5" />
                  <span>{errorMessage}</span>
                </div>
              )}

              {/* Google Verified Banner */}
              {googleProfile && (
                <div className="mb-4 p-3 rounded-xl bg-emerald-50 border border-emerald-200/90 text-emerald-900 flex items-start gap-2.5 animate-in fade-in">
                  <div className="p-1 rounded-lg bg-white border border-emerald-200 shrink-0 mt-0.5 shadow-2xs">
                    <GoogleLogoSvg className="w-4 h-4" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-bold text-emerald-950 flex items-center justify-between gap-1">
                      <span>Google Account Verified</span>
                      <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-200/80 text-emerald-900 font-bold">
                        READY
                      </span>
                    </div>
                    <div className="text-[11px] font-medium text-emerald-800 truncate">
                      {googleProfile.email}
                    </div>
                    <p className="text-[10px] text-emerald-700/90 mt-0.5 leading-snug">
                      {googleNotice || "No existing account found with this Google ID. Select your role below to complete registration."}
                    </p>
                  </div>
                </div>
              )}

              {/* Direct Sign Up with Google Button (when not yet authenticated via Google) */}
              {!googleProfile && selectedRole === null && (
                <div className="mb-3">
                  <button
                    type="button"
                    onClick={() => setIsGoogleModalOpen(true)}
                    disabled={isSubmitting || googleLoading}
                    className="w-full py-2 px-4 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold text-xs sm:text-sm flex items-center justify-center gap-2.5 shadow-xs hover:shadow-sm transition-all active:scale-[0.99] cursor-pointer disabled:opacity-60"
                  >
                    <GoogleLogoSvg className="w-4 h-4 shrink-0" />
                    <span>{googleLoading ? "Connecting to Google..." : "Sign up with Google"}</span>
                  </button>
                  <div className="relative my-2.5">
                    <div className="absolute inset-0 flex items-center">
                      <div className="w-full border-t border-slate-200/80" />
                    </div>
                    <div className="relative flex justify-center text-[10px] font-mono uppercase tracking-wider text-slate-400">
                      <span className="bg-white px-2.5">or choose role to register</span>
                    </div>
                  </div>
                </div>
              )}

              {/* STEP 0: ROLE SELECTION */}
              {selectedRole === null && (
                <div>
                  <div className="mb-3">
                    <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#E6F4EA] border border-[#B7E1CD] text-[#008C45] text-[10px] font-mono font-bold uppercase tracking-wider mb-1.5">
                      <Sparkles className="w-3 h-3 text-[#008C45]" />
                      <span>ONBOARDING WORKFLOW</span>
                    </div>
                    <h1 className="font-display font-bold text-xl text-[#0f2e1e] tracking-tight leading-tight">
                      How will you use AgriSentinel?
                    </h1>
                    <p className="text-xs text-[#64748b] mt-0.5 leading-snug">
                      Select your registration path to access tailored landholder tools or departmental workflows.
                    </p>
                  </div>

                  <div className="space-y-2.5">
                    {/* Option A: Farmer Card */}
                    <div 
                      onClick={() => setSelectedRole('FARMER')}
                      className="p-3.5 rounded-xl border-2 border-emerald-500/30 hover:border-[#008C45] bg-emerald-50/20 hover:bg-emerald-50/40 cursor-pointer transition-all duration-200 group shadow-xs hover:shadow-md"
                    >
                      <div className="flex items-center justify-between mb-1">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-lg bg-[#E6F4EA] border border-[#B7E1CD] flex items-center justify-center text-[#008C45] group-hover:scale-105 transition-transform">
                            <Tractor className="w-4 h-4" />
                          </div>
                          <h3 className="font-display font-bold text-sm sm:text-base text-[#0f2e1e] group-hover:text-[#008C45] transition-colors">
                            Farmer / Landholder
                          </h3>
                        </div>
                        <span className="text-[9px] font-mono px-2 py-0.5 rounded-full bg-[#E6F4EA] border border-[#B7E1CD] text-[#008C45] font-bold shrink-0">
                          INSTANT
                        </span>
                      </div>
                      <p className="text-xs text-[#64748b] leading-snug">
                        Register cadastral fields, request UAV surveys, and download harvest yield certificates.
                      </p>
                      <div className="mt-2 pt-1.5 border-t border-emerald-100 flex items-center justify-between text-xs font-mono text-[#008C45] font-bold">
                        <span>Register as Farmer</span>
                        <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                      </div>
                    </div>

                    {/* Option B: Government Official Card */}
                    <div 
                      onClick={() => setSelectedRole('GOVERNMENT_OFFICIAL')}
                      className="p-3.5 rounded-xl border-2 border-sky-500/30 hover:border-[#0284c7] bg-sky-50/20 hover:bg-sky-50/40 cursor-pointer transition-all duration-200 group shadow-xs hover:shadow-md"
                    >
                      <div className="flex items-center justify-between mb-1">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-lg bg-sky-50 border border-sky-200 flex items-center justify-center text-[#0284c7] group-hover:scale-105 transition-transform">
                            <Landmark className="w-4 h-4" />
                          </div>
                          <h3 className="font-display font-bold text-sm sm:text-base text-[#0f2e1e] group-hover:text-[#0284c7] transition-colors">
                            Government Official
                          </h3>
                        </div>
                        <span className="text-[9px] font-mono px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-700 font-bold shrink-0">
                          APPROVAL
                        </span>
                      </div>
                      <p className="text-xs text-[#64748b] leading-snug">
                        Department of Agriculture & Revenue access to district records, UAV scans, and audits.
                      </p>
                      <div className="mt-2 pt-1.5 border-t border-sky-100 flex items-center justify-between text-xs font-mono text-[#0284c7] font-bold">
                        <span>Request Official Access</span>
                        <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                      </div>
                    </div>
                  </div>

                  <div className="mt-3 pt-2 border-t border-slate-100/70 text-center text-xs text-[#64748b]">
                    Already have an account?{' '}
                    <Link to="/login" className="text-[#008C45] hover:text-[#007038] font-bold hover:underline">
                      Sign in here
                    </Link>
                  </div>
                </div>
              )}

              {/* FARMER REGISTRATION MULTI-STEP FLOW */}
              {selectedRole === 'FARMER' && !farmerSuccess && (
                <div>
                  {/* Stepper Header (Inspired by AgriStack multi-step progress) */}
                  <div className="mb-4 pb-2.5 border-b border-gray-100">
                    <div className="flex items-center justify-between mb-2">
                      <button 
                        type="button"
                        onClick={() => {
                          if (farmerStep > 1) setFarmerStep(farmerStep - 1);
                          else setSelectedRole(null);
                        }}
                        className="flex items-center gap-1 text-xs text-[#64748b] hover:text-[#0f172a] font-medium cursor-pointer"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                        <span>Back</span>
                      </button>

                      <div className="flex items-center gap-1.5 font-mono text-xs text-[#008C45]">
                        <span className="text-gray-500">Step {farmerStep} of 4:</span>
                        <strong className="text-[#0f2e1e]">
                          {farmerStep === 1 && "Personal Info"}
                          {farmerStep === 2 && "Field Location"}
                          {farmerStep === 3 && "Agriculture Data"}
                          {farmerStep === 4 && "Consent"}
                        </strong>
                      </div>
                    </div>

                    {/* Progress Step Bar */}
                    <div className="grid grid-cols-4 gap-1.5">
                      {[1, 2, 3, 4].map((step) => (
                        <div 
                          key={step} 
                          className={`h-1.5 rounded-full transition-all duration-300 ${
                            step <= farmerStep ? 'bg-[#008C45]' : 'bg-gray-200'
                          }`}
                        />
                      ))}
                    </div>
                  </div>

                  {/* STEP 1: PERSONAL INFORMATION */}
                  {farmerStep === 1 && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                          Full Name *
                        </label>
                        <input 
                          type="text" 
                          required
                          value={farmerData.full_name} 
                          onChange={(e) => setFarmerData({...farmerData, full_name: e.target.value})}
                          placeholder="e.g. Ramesh Chandra Sahoo"
                          className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] placeholder:text-gray-400 focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                        />
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            Mobile Number *
                          </label>
                          <input 
                            type="tel" 
                            required
                            value={farmerData.mobile_number} 
                            onChange={(e) => setFarmerData({...farmerData, mobile_number: e.target.value})}
                            placeholder="10-digit number"
                            className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] placeholder:text-gray-400 focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                          />
                        </div>
                        <div>
                          <div className="flex items-center justify-between mb-1">
                            <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569]">
                              Email {googleProfile ? "(Google Verified)" : "(Optional)"}
                            </label>
                            {googleProfile && (
                              <span className="text-[9px] font-mono font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">
                                ✓ Verified
                              </span>
                            )}
                          </div>
                          <input 
                            type="email" 
                            readOnly={!!googleProfile}
                            value={farmerData.email} 
                            onChange={(e) => setFarmerData({...farmerData, email: e.target.value})}
                            placeholder="farmer@example.com"
                            className={`w-full px-3 py-2 rounded-xl border text-xs text-[#0f172a] placeholder:text-gray-400 transition-all ${
                              googleProfile
                                ? 'bg-slate-50 border-emerald-300 text-slate-600 cursor-not-allowed'
                                : 'border-gray-300 bg-white focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15'
                            }`}
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            Password *
                          </label>
                          <input 
                            type="password" 
                            required
                            value={farmerData.password} 
                            onChange={(e) => setFarmerData({...farmerData, password: e.target.value})}
                            placeholder="Min 8 characters"
                            className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] placeholder:text-gray-400 focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            Confirm Password *
                          </label>
                          <input 
                            type="password" 
                            required
                            value={farmerData.confirm_password} 
                            onChange={(e) => setFarmerData({...farmerData, confirm_password: e.target.value})}
                            placeholder="Re-enter password"
                            className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] placeholder:text-gray-400 focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                          />
                        </div>
                      </div>

                      <div>
                        <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                          Preferred Language
                        </label>
                        <select 
                          value={farmerData.preferred_language}
                          onChange={(e) => setFarmerData({...farmerData, preferred_language: e.target.value})}
                          className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                        >
                          <option value="Odia">Odia (ଓଡ଼ିଆ)</option>
                          <option value="English">English</option>
                          <option value="Hindi">Hindi (हिन्दी)</option>
                        </select>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          if (!farmerData.full_name || !farmerData.mobile_number || !farmerData.password) {
                            setErrorMessage("Please fill all required personal fields.");
                            return;
                          }
                          if (farmerData.password !== farmerData.confirm_password) {
                            setErrorMessage("Passwords do not match.");
                            return;
                          }
                          setErrorMessage(null);
                          setFarmerStep(2);
                        }}
                        className="w-full mt-2 py-3 rounded-xl bg-[#008C45] hover:bg-[#007338] text-white font-mono font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm hover:shadow-md transition-all active:scale-[0.99] cursor-pointer"
                      >
                        <span>Continue to Location</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {/* STEP 2: LOCATION INFORMATION (Odisha Dropdowns) */}
                  {farmerStep === 2 && (
                    <div className="space-y-3">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            State
                          </label>
                          <input 
                            type="text" 
                            disabled 
                            value={farmerData.state} 
                            className="w-full px-3 py-2 rounded-xl border border-gray-200 bg-gray-50 text-xs text-gray-500 font-mono"
                          />
                        </div>

                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            District *
                          </label>
                          <select 
                            value={farmerData.district}
                            onChange={(e) => {
                              const newDist = e.target.value;
                              const firstBlock = ODISHA_LOCATIONS[newDist]?.[0] || 'Block';
                              setFarmerData({...farmerData, district: newDist, sub_district: firstBlock});
                            }}
                            className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                          >
                            {Object.keys(ODISHA_LOCATIONS).map((dist) => (
                              <option key={dist} value={dist}>{dist}</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            Sub-District / Block *
                          </label>
                          <select 
                            value={farmerData.sub_district}
                            onChange={(e) => setFarmerData({...farmerData, sub_district: e.target.value})}
                            className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                          >
                            {(ODISHA_LOCATIONS[farmerData.district] || []).map((b) => (
                              <option key={b} value={b}>{b}</option>
                            ))}
                          </select>
                        </div>

                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            PIN Code *
                          </label>
                          <input 
                            type="text" 
                            required
                            value={farmerData.pin_code}
                            onChange={(e) => setFarmerData({...farmerData, pin_code: e.target.value})}
                            placeholder="6-digit PIN"
                            className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] placeholder:text-gray-400 focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            Village / Mouza *
                          </label>
                          <input 
                            type="text" 
                            required
                            value={farmerData.village}
                            onChange={(e) => setFarmerData({...farmerData, village: e.target.value})}
                            placeholder="Village name"
                            className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] placeholder:text-gray-400 focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                          />
                        </div>

                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            Gram Panchayat (Optional)
                          </label>
                          <input 
                            type="text" 
                            value={farmerData.gram_panchayat}
                            onChange={(e) => setFarmerData({...farmerData, gram_panchayat: e.target.value})}
                            placeholder="GP name"
                            className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] placeholder:text-gray-400 focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                          />
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          if (!farmerData.village || !farmerData.pin_code) {
                            setErrorMessage("Please specify your Village and PIN Code.");
                            return;
                          }
                          setErrorMessage(null);
                          setFarmerStep(3);
                        }}
                        className="w-full mt-2 py-3 rounded-xl bg-[#008C45] hover:bg-[#007338] text-white font-mono font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm hover:shadow-md transition-all active:scale-[0.99] cursor-pointer"
                      >
                        <span>Continue to Agricultural Info</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {/* STEP 3: AGRICULTURAL INFORMATION */}
                  {farmerStep === 3 && (
                    <div className="space-y-3">
                      <div>
                        <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                          Primary Harvest Crop
                        </label>
                        <select 
                          value={farmerData.primary_crop}
                          onChange={(e) => setFarmerData({...farmerData, primary_crop: e.target.value})}
                          className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                        >
                          <option value="Paddy (Swarna - MTU 7029)">Paddy (Swarna - MTU 7029)</option>
                          <option value="Paddy (Pooja - CR 1009)">Paddy (Pooja - CR 1009)</option>
                          <option value="Paddy (Lalat)">Paddy (Lalat)</option>
                          <option value="Paddy (Hasanta)">Paddy (Hasanta)</option>
                          <option value="Other Paddy Variety">Other Paddy Variety</option>
                        </select>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            Land Ownership Type
                          </label>
                          <select 
                            value={farmerData.land_ownership_type}
                            onChange={(e) => setFarmerData({...farmerData, land_ownership_type: e.target.value})}
                            className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                          >
                            <option value="Owner">Owner / Cultivator</option>
                            <option value="Tenant">Tenant Farmer</option>
                            <option value="Sharecropper">Sharecropper</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            Approx. Total Area (Hectares)
                          </label>
                          <input 
                            type="number" 
                            step="0.1" 
                            min="0.1"
                            value={farmerData.approximate_land_area}
                            onChange={(e) => setFarmerData({...farmerData, approximate_land_area: parseFloat(e.target.value) || 1.0})}
                            className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            Farming Category
                          </label>
                          <select 
                            value={farmerData.farming_category}
                            onChange={(e) => setFarmerData({...farmerData, farming_category: e.target.value})}
                            className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                          >
                            <option value="Marginal">Marginal (&lt; 1 Ha)</option>
                            <option value="Small">Small (1 - 2 Ha)</option>
                            <option value="Medium">Medium (2 - 10 Ha)</option>
                            <option value="Large">Large (&gt; 10 Ha)</option>
                          </select>
                        </div>

                        <div>
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                            Field Parcels
                          </label>
                          <input 
                            type="number" 
                            min="1" 
                            max="20"
                            value={farmerData.number_of_fields}
                            onChange={(e) => setFarmerData({...farmerData, number_of_fields: parseInt(e.target.value, 10) || 1})}
                            className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                          />
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={() => setFarmerStep(4)}
                        className="w-full mt-2 py-3 rounded-xl bg-[#008C45] hover:bg-[#007338] text-white font-mono font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm hover:shadow-md transition-all active:scale-[0.99] cursor-pointer"
                      >
                        <span>Continue to Consent & Verification</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}

                  {/* STEP 4: CONSENT & VERIFICATION */}
                  {farmerStep === 4 && (
                    <div className="space-y-3">
                      <div className="p-3 rounded-xl bg-gray-50 border border-gray-200 space-y-2 text-xs text-[#334155]">
                        <label className="flex items-start gap-2 cursor-pointer">
                          <input 
                            type="checkbox" 
                            checked={farmerData.consent_terms}
                            onChange={(e) => setFarmerData({...farmerData, consent_terms: e.target.checked})}
                            className="mt-0.5 w-3.5 h-3.5 rounded border-gray-300 accent-[#008C45]"
                          />
                          <span className="text-[11px] leading-tight">I accept the <strong>Terms & Conditions</strong> of AgriSentinel.</span>
                        </label>

                        <label className="flex items-start gap-2 cursor-pointer">
                          <input 
                            type="checkbox" 
                            checked={farmerData.consent_privacy}
                            onChange={(e) => setFarmerData({...farmerData, consent_privacy: e.target.checked})}
                            className="mt-0.5 w-3.5 h-3.5 rounded border-gray-300 accent-[#008C45]"
                          />
                          <span className="text-[11px] leading-tight">I acknowledge the <strong>Privacy Notice</strong> on agricultural data governance.</span>
                        </label>

                        <label className="flex items-start gap-2 cursor-pointer">
                          <input 
                            type="checkbox" 
                            checked={farmerData.consent_field_data}
                            onChange={(e) => setFarmerData({...farmerData, consent_field_data: e.target.checked})}
                            className="mt-0.5 w-3.5 h-3.5 rounded border-gray-300 accent-[#008C45]"
                          />
                          <span className="text-[11px] leading-tight">I consent to <strong>UAV aerial imagery capture</strong> & cadastral verification.</span>
                        </label>
                      </div>

                      {/* Development Mock OTP Notification */}
                      <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-[#008C45]">
                        <div className="flex items-center gap-1.5 font-bold text-[11px] mb-0.5">
                          <ShieldCheck className="w-3.5 h-3.5" />
                          <span>Development Mode OTP Verification</span>
                        </div>
                        <div className="text-emerald-700 text-[10px]">Pre-filled verification OTP code: <strong>123456</strong></div>
                      </div>

                      <button
                        type="button"
                        disabled={isSubmitting}
                        onClick={handleFarmerSubmit}
                        className="w-full py-3 px-5 rounded-xl bg-[#008C45] hover:bg-[#007338] text-white font-mono font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm hover:shadow-md transition-all active:scale-[0.99] disabled:opacity-60 cursor-pointer"
                      >
                        {isSubmitting ? (
                          <>
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />
                            <span>Creating Profile...</span>
                          </>
                        ) : (
                          <>
                            <span>Complete Registration</span>
                            <CheckCircle2 className="w-3.5 h-3.5" />
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* FARMER SUCCESS SCREEN */}
              {farmerSuccess && (
                <div className="py-6 text-center flex flex-col items-center">
                  <div className="w-14 h-14 rounded-full bg-emerald-50 border-2 border-[#008C45] flex items-center justify-center mb-3 shadow-sm">
                    <CheckCircle2 className="w-8 h-8 text-[#008C45]" />
                  </div>
                  <h2 className="font-display font-bold text-xl sm:text-2xl text-[#0f172a]">
                    Welcome to AgriSentinel!
                  </h2>
                  <p className="text-[#64748b] text-xs mt-1 max-w-sm">
                    Your farmer account has been created successfully. Redirecting to your agricultural dashboard...
                  </p>
                  <div className="mt-4 flex items-center gap-2 text-xs font-mono text-[#008C45]">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Loading Farmer Portal...</span>
                  </div>
                </div>
              )}

              {/* GOVERNMENT OFFICIAL ACCESS REQUEST FORM */}
              {selectedRole === 'GOVERNMENT_OFFICIAL' && !officialSubmitted && (
                <div>
                  <div className="mb-3.5 flex items-center justify-between pb-2 border-b border-gray-100">
                    <button 
                      type="button"
                      onClick={() => setSelectedRole(null)}
                      className="flex items-center gap-1 text-xs text-[#64748b] hover:text-[#0f172a] font-medium cursor-pointer"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Back to Roles</span>
                    </button>

                    <span className="text-[9px] font-mono px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-700 font-bold">
                      OFFICIAL ACCESS REQUEST
                    </span>
                  </div>

                  <div className="mb-3 p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-800 flex items-start gap-2">
                    <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                    <span className="text-[11px] leading-tight">
                      <strong>Verification Notice:</strong> Official access is subject to credential verification and departmental approval.
                    </span>
                  </div>

                  <form onSubmit={handleOfficialSubmit} className="space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                          Full Name *
                        </label>
                        <input 
                          type="text" 
                          required
                          value={officialData.full_name}
                          onChange={(e) => setOfficialData({...officialData, full_name: e.target.value})}
                          placeholder="Dr. Subhashree Dash"
                          className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                        />
                      </div>

                      <div>
                        <div className="flex items-center justify-between mb-1">
                          <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569]">
                            Official Gov Email *
                          </label>
                          {googleProfile && (
                            <span className="text-[9px] font-mono font-bold text-emerald-700 bg-emerald-100 px-1.5 py-0.5 rounded">
                              ✓ Verified
                            </span>
                          )}
                        </div>
                        <input 
                          type="email" 
                          required
                          readOnly={!!googleProfile}
                          value={officialData.official_email}
                          onChange={(e) => setOfficialData({...officialData, official_email: e.target.value})}
                          placeholder="official@odisha.gov.in"
                          className={`w-full px-3 py-2 rounded-xl border text-xs text-[#0f172a] transition-all ${
                            googleProfile
                              ? 'bg-slate-50 border-emerald-300 text-slate-600 cursor-not-allowed'
                              : 'border-gray-300 bg-white focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15'
                          }`}
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                          Mobile Number *
                        </label>
                        <input 
                          type="tel" 
                          required
                          value={officialData.mobile_number}
                          onChange={(e) => setOfficialData({...officialData, mobile_number: e.target.value})}
                          placeholder="10-digit number"
                          className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                          Password *
                        </label>
                        <input 
                          type="password" 
                          required
                          value={officialData.password}
                          onChange={(e) => setOfficialData({...officialData, password: e.target.value})}
                          placeholder="Min 8 characters"
                          className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                          Department *
                        </label>
                        <input 
                          type="text" 
                          required
                          value={officialData.department}
                          onChange={(e) => setOfficialData({...officialData, department: e.target.value})}
                          placeholder="Dept of Agriculture"
                          className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                        />
                      </div>

                      <div>
                        <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                          Designation *
                        </label>
                        <input 
                          type="text" 
                          required
                          value={officialData.designation}
                          onChange={(e) => setOfficialData({...officialData, designation: e.target.value})}
                          placeholder="Agricultural Officer"
                          className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                        />
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                          District *
                        </label>
                        <select 
                          value={officialData.requested_district}
                          onChange={(e) => setOfficialData({...officialData, requested_district: e.target.value})}
                          className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                        >
                          {Object.keys(ODISHA_LOCATIONS).map((dist) => (
                            <option key={dist} value={dist}>{dist}</option>
                          ))}
                        </select>
                      </div>

                      <div>
                        <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                          Invitation Code
                        </label>
                        <input 
                          type="text" 
                          value={officialData.invitation_code}
                          onChange={(e) => setOfficialData({...officialData, invitation_code: e.target.value})}
                          placeholder="e.g. ODISHA-AGRI-2026"
                          className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                        />
                      </div>
                    </div>

                    <div>
                      <label className="block text-[10px] font-mono uppercase tracking-wider font-bold text-[#475569] mb-1">
                        Reason for Access Scope *
                      </label>
                      <textarea 
                        required
                        rows={2}
                        value={officialData.reason}
                        onChange={(e) => setOfficialData({...officialData, reason: e.target.value})}
                        placeholder="Explain your operational responsibility and required access scope..."
                        className="w-full px-3 py-2 rounded-xl border border-gray-300 bg-white text-xs text-[#0f172a] focus:outline-none focus:border-[#008C45] focus:ring-2 focus:ring-[#008C45]/15 transition-all"
                      />
                    </div>

                    <button
                      type="submit"
                      disabled={isSubmitting}
                      className="w-full py-3 rounded-xl bg-[#008C45] hover:bg-[#007338] text-white font-mono font-bold text-xs uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm hover:shadow-md transition-all active:scale-[0.99] disabled:opacity-60 cursor-pointer"
                    >
                      {isSubmitting ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-white" />
                          <span>Submitting Request...</span>
                        </>
                      ) : (
                        <>
                          <span>Submit Official Request</span>
                          <ArrowRight className="w-3.5 h-3.5" />
                        </>
                      )}
                    </button>
                  </form>
                </div>
              )}

              {/* OFFICIAL SUBMITTED PENDING SCREEN */}
              {officialSubmitted && (
                <div className="py-6 text-center flex flex-col items-center">
                  <div className="w-14 h-14 rounded-full bg-amber-50 border-2 border-amber-300 flex items-center justify-center mb-3">
                    <Clock className="w-7 h-7 text-amber-600" />
                  </div>
                  <h2 className="font-display font-bold text-xl text-[#0f172a]">
                    Access Request Submitted
                  </h2>
                  <div className="mt-2 px-2.5 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-xs font-mono text-amber-800 font-bold">
                    STATUS: PENDING ADMINISTRATOR APPROVAL
                  </div>
                  <p className="text-[#64748b] text-xs mt-2.5 max-w-sm leading-relaxed">
                    Your official access request for <strong>{officialData.official_email}</strong> has been logged. An administrator will review your credentials before access is granted.
                  </p>
                  <Link
                    to="/login"
                    className="mt-4 px-5 py-2.5 rounded-xl bg-[#008C45] hover:bg-[#007338] text-white font-mono text-xs uppercase tracking-wider font-bold shadow-md transition-all"
                  >
                    Return to Sign In
                  </Link>
                </div>
              )}

            </div>
          </div>

        </div>
      </main>

      {/* 4. Institutional Footer */}
      <footer className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-2 flex items-center justify-between text-[11px] text-slate-500 z-10 shrink-0 border-t border-gray-200/70 flex-wrap gap-2">
        <div>© 2026 AgriSentinel Platform • Digital Public Infrastructure for Agriculture</div>
        <div className="flex items-center gap-4">
          <Link to="/privacy" className="hover:text-slate-800 transition-colors">Privacy Policy</Link>
          <Link to="/terms" className="hover:text-slate-800 transition-colors">Terms of Service</Link>
          <span className="text-emerald-600 font-mono text-[10px]">● System Online</span>
        </div>
      </footer>

      {/* Google Authentication Modal */}
      <GoogleAuthModal
        isOpen={isGoogleModalOpen}
        onClose={() => setIsGoogleModalOpen(false)}
        onSelectGoogleUser={handleGoogleSignupSelect}
        mode="signup"
        isLoading={googleLoading}
      />

    </div>
  );
};

export default SignupPage;
