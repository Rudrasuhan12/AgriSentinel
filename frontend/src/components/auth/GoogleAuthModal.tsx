import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { X, ArrowRight, UserPlus, Sparkles, AlertCircle } from 'lucide-react';
import { GoogleAuthPayload } from '../../context/AuthContext';

export const GoogleLogoSvg: React.FC<{ className?: string }> = ({ className = "w-5 h-5" }) => (
  <svg className={className} viewBox="0 0 24 24">
    <path
      fill="#4285F4"
      d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
    />
    <path
      fill="#34A853"
      d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
    />
    <path
      fill="#FBBC05"
      d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
    />
    <path
      fill="#EA4335"
      d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
    />
  </svg>
);

interface GoogleAccountOption {
  email: string;
  name: string;
  avatar: string;
  roleHint: string;
  isExistingDemo: boolean;
}

const PRESET_ACCOUNTS: GoogleAccountOption[] = [
  {
    email: 'official@agrisentinel.local',
    name: 'Dr. Subhashree Dash',
    avatar: 'https://images.unsplash.com/photo-1573496359142-b8d87734a5a2?w=150&auto=format&fit=crop&q=80',
    roleHint: 'Registered Official • DAO Cuttack',
    isExistingDemo: true
  },
  {
    email: 'farmer@agrisentinel.local',
    name: 'Ramesh Mohapatra',
    avatar: 'https://images.unsplash.com/photo-1507003211169-0a1dd7228f2d?w=150&auto=format&fit=crop&q=80',
    roleHint: 'Registered Farmer • Salepur Mouza',
    isExistingDemo: true
  },
  {
    email: 'new.farmer.odisha@gmail.com',
    name: 'Bhabani Sahu',
    avatar: 'https://images.unsplash.com/photo-1544005313-94ddf0286df2?w=150&auto=format&fit=crop&q=80',
    roleHint: 'Unregistered Google Account • Tests Auto-Redirect to Sign Up',
    isExistingDemo: false
  }
];

interface GoogleAuthModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectGoogleUser: (payload: GoogleAuthPayload) => void;
  mode?: 'signin' | 'signup';
  isLoading?: boolean;
}

export const GoogleAuthModal: React.FC<GoogleAuthModalProps> = ({
  isOpen,
  onClose,
  onSelectGoogleUser,
  mode = 'signin',
  isLoading = false
}) => {
  const [customEmail, setCustomEmail] = useState('');
  const [customName, setCustomName] = useState('');
  const [isCustomMode, setIsCustomMode] = useState(false);
  const [customError, setCustomError] = useState<string | null>(null);

  useEffect(() => {
    const clientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
    if (isOpen && clientId && (window as any).google?.accounts?.id) {
      try {
        const google = (window as any).google;
        google.accounts.id.initialize({
          client_id: clientId,
          callback: (response: any) => {
            if (response?.credential) {
              onSelectGoogleUser({ credential: response.credential });
            }
          }
        });
        const btnContainer = document.getElementById('google-official-btn');
        if (btnContainer) {
          btnContainer.innerHTML = '';
          google.accounts.id.renderButton(btnContainer, {
            theme: 'outline',
            size: 'large',
            width: 380,
            text: mode === 'signup' ? 'signup_with' : 'signin_with',
            shape: 'rectangular',
          });
        }
      } catch (err) {
        console.warn('Google Identity Services notice:', err);
      }
    }
  }, [isOpen, mode]);

  if (!isOpen) return null;

  const handleCustomSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setCustomError(null);
    if (!customEmail.trim() || !customEmail.includes('@')) {
      setCustomError('Please enter a valid Google email address.');
      return;
    }
    const nameVal = customName.trim() || customEmail.split('@')[0];
    onSelectGoogleUser({
      email: customEmail.trim().toLowerCase(),
      name: nameVal,
      google_id: `g_${Date.now()}`,
      avatar_url: `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(nameVal)}`
    });
  };

  return (
    <AnimatePresence>
      <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-sm">
        <motion.div
          initial={{ opacity: 0, scale: 0.95, y: 10 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.95, y: 10 }}
          transition={{ duration: 0.2 }}
          className="relative w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-100 overflow-hidden text-slate-800"
        >
          {/* Header */}
          <div className="p-6 pb-4 border-b border-slate-100 flex items-start justify-between">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-center shrink-0">
                <GoogleLogoSvg className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold text-slate-900 flex items-center gap-1.5">
                  <span>{mode === 'signup' ? 'Sign up with Google' : 'Sign in with Google'}</span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-bold border border-blue-100">
                    OAuth 2.0
                  </span>
                </h3>
                <p className="text-xs text-slate-500">
                  Choose an account to continue to <span className="font-semibold text-emerald-700">AgriSentinel</span>
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Body */}
          <div className="p-6 pt-4">
            {!isCustomMode ? (
              <div className="flex flex-col gap-2.5">
                {/* Official Google Identity Services SDK Render Target */}
                <div id="google-official-btn" className="flex justify-center empty:hidden mb-1" />

                <div className="text-[11px] font-mono uppercase tracking-wider text-slate-400 font-semibold mb-0.5">
                  Select Google Account
                </div>

                {PRESET_ACCOUNTS.map((acc) => (
                  <button
                    key={acc.email}
                    disabled={isLoading}
                    onClick={() =>
                      onSelectGoogleUser({
                        email: acc.email,
                        name: acc.name,
                        google_id: `g_${acc.email}`,
                        avatar_url: acc.avatar
                      })
                    }
                    className="w-full flex items-center gap-3.5 p-3 rounded-xl border border-slate-200/80 hover:border-emerald-500 hover:bg-emerald-50/40 transition-all text-left group cursor-pointer active:scale-[0.99] disabled:opacity-50"
                  >
                    <img
                      src={acc.avatar}
                      alt={acc.name}
                      className="w-10 h-10 rounded-full object-cover border border-slate-200 shrink-0"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-slate-900 truncate group-hover:text-emerald-700">
                          {acc.name}
                        </span>
                        {acc.isExistingDemo ? (
                          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold">
                            Existing
                          </span>
                        ) : (
                          <span className="text-[9px] font-mono px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">
                            Unregistered
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">{acc.email}</div>
                      <div className="text-[10px] text-slate-400 mt-0.5 truncate">{acc.roleHint}</div>
                    </div>
                    <ArrowRight className="w-4 h-4 text-slate-300 group-hover:text-emerald-600 transition-transform group-hover:translate-x-0.5 shrink-0" />
                  </button>
                ))}

                {/* Custom Account Toggle */}
                <button
                  type="button"
                  onClick={() => setIsCustomMode(true)}
                  className="mt-2 w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-xl border border-dashed border-slate-300 hover:border-slate-400 hover:bg-slate-50 text-xs font-semibold text-slate-600 transition-all cursor-pointer"
                >
                  <UserPlus className="w-3.5 h-3.5 text-slate-500" />
                  <span>Use another Google account</span>
                </button>
              </div>
            ) : (
              <form onSubmit={handleCustomSubmit} className="flex flex-col gap-3">
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-bold text-slate-800">Enter Google Account Details</span>
                  <button
                    type="button"
                    onClick={() => setIsCustomMode(false)}
                    className="text-[11px] text-emerald-700 font-semibold hover:underline cursor-pointer"
                  >
                    ← Back to accounts
                  </button>
                </div>

                {customError && (
                  <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-rose-700 text-xs flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span>{customError}</span>
                  </div>
                )}

                <div>
                  <label className="block text-[10px] font-mono uppercase font-bold text-slate-500 mb-1">
                    Google Email
                  </label>
                  <input
                    type="email"
                    required
                    value={customEmail}
                    onChange={(e) => setCustomEmail(e.target.value)}
                    placeholder="your.email@gmail.com"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-emerald-600 focus:ring-1 focus:ring-emerald-600/30"
                  />
                </div>

                <div>
                  <label className="block text-[10px] font-mono uppercase font-bold text-slate-500 mb-1">
                    Full Name (as on Google profile)
                  </label>
                  <input
                    type="text"
                    value={customName}
                    onChange={(e) => setCustomName(e.target.value)}
                    placeholder="e.g. Priyabrata Nayak"
                    className="w-full px-3 py-2 rounded-xl border border-slate-300 text-xs focus:outline-none focus:border-emerald-600 focus:ring-1 focus:ring-emerald-600/30"
                  />
                </div>

                <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200/80 text-[11px] text-slate-500">
                  <div className="font-semibold text-slate-700 flex items-center gap-1.5 mb-0.5">
                    <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Automatic Account Detection</span>
                  </div>
                  If this email is registered, you will be logged in immediately. If it does not exist yet, you will be redirected to the sign up page to complete registration.
                </div>

                <button
                  type="submit"
                  disabled={isLoading}
                  className="mt-1 w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-mono text-xs font-bold uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer disabled:opacity-60"
                >
                  <span>Continue with Google</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
              </form>
            )}
          </div>

          {/* Footer Notice */}
          <div className="px-6 py-3 bg-slate-50 border-t border-slate-100 flex items-center justify-between text-[10px] text-slate-400">
            <span>To continue, Google will share your name and email address with AgriSentinel.</span>
          </div>
        </motion.div>
      </div>
    </AnimatePresence>
  );
};
