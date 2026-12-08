import React, { useState, useRef, useEffect, useMemo } from 'react';
import {
  Camera,
  Upload,
  Sparkles,
  ShieldCheck,
  Loader2,
  Sparkle,
  Wand2,
  AlertCircle,
  RotateCcw,
  Layers,
  Palette,
  Ruler,
  Download,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import { Outfit, WardrobeItem, UserProfile, TryOnAnalysis } from '../../types/wardrobe';

interface TryOnViewProps {
  profile: UserProfile;
  wardrobe: WardrobeItem[];
  looks: Outfit[];
  selectedOutfit: Outfit | null;
  onUpdateProfilePhoto: (photoUrl: string) => void;
  onSelectOutfit: (outfit: Outfit) => void;
  onSaveLook: (outfit: Outfit) => void;
  onNavigateToStylist: () => void;
}

const CATEGORY_ORDER: Record<string, number> = {
  dresses: 1,
  tops: 2,
  bottoms: 3,
  footwear: 4,
  accessories: 5,
  jewellery: 6,
};

const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);
const ALLOWED_UPLOAD_EXTENSIONS = /\.(jpe?g|png|webp)$/i;
const MAX_UPLOAD_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('Could not read the selected image file.'));
      }
    };
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.readAsDataURL(file);
  });
}

function optimizeImageDataUrl(
  dataUrl: string,
  maxDimension: number,
  quality = 0.88
): Promise<string> {
  return new Promise((resolve) => {
    if (!dataUrl.startsWith('data:image/')) {
      resolve(dataUrl);
      return;
    }

    const img = new Image();
    img.onload = () => {
      try {
        const { naturalWidth: w, naturalHeight: h } = img;
        if (!w || !h) {
          resolve(dataUrl);
          return;
        }
        const longest = Math.max(w, h);
        const needsResize = longest > maxDimension;
        const needsCompress = dataUrl.length > 480_000;

        if (!needsResize && !needsCompress) {
          resolve(dataUrl);
          return;
        }

        const scale = needsResize ? maxDimension / longest : 1;
        const targetW = Math.max(1, Math.round(w * scale));
        const targetH = Math.max(1, Math.round(h * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);
        const compressed = canvas.toDataURL('image/jpeg', quality);
        resolve(compressed.length < dataUrl.length ? compressed : dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

function resolveCanonicalOutfit(
  candidate: Outfit | null,
  savedLooks: Outfit[]
): Outfit | null {
  if (!candidate) return null;
  const savedMatch = savedLooks.find((l) => l.id === candidate.id);
  if (!savedMatch) return candidate;
  // Prefer the saved copy when it holds a persisted try-on image or newer analysis
  return {
    ...candidate,
    ...savedMatch,
    tryOnImageUrl: savedMatch.tryOnImageUrl || candidate.tryOnImageUrl || null,
    tryOnAnalysis: savedMatch.tryOnAnalysis || candidate.tryOnAnalysis || null,
  };
}

export const TryOnView: React.FC<TryOnViewProps> = ({
  profile,
  wardrobe,
  looks,
  selectedOutfit,
  onUpdateProfilePhoto,
  onSelectOutfit,
  onSaveLook,
  onNavigateToStylist,
}) => {
  const initialOutfit = resolveCanonicalOutfit(selectedOutfit || looks[0] || null, looks);

  const [activeOutfit, setActiveOutfit] = useState<Outfit | null>(initialOutfit);
  const [isGeneratingTryOn, setIsGeneratingTryOn] = useState(false);
  const [tryOnImage, setTryOnImage] = useState<string | null>(
    initialOutfit?.tryOnImageUrl || null
  );
  const [tryOnAnalysis, setTryOnAnalysis] = useState<TryOnAnalysis | null>(
    initialOutfit?.tryOnAnalysis || null
  );
  const [activeGarmentId, setActiveGarmentId] = useState<string | null>(null);
  const [tryOnStatus, setTryOnStatus] = useState<string | null>(null);
  const [tryOnError, setTryOnError] = useState<string | null>(null);
  const [tryOnSuccess, setTryOnSuccess] = useState<string | null>(null);
  const [photoUploadError, setPhotoUploadError] = useState<string | null>(null);
  const [cooldownSeconds, setCooldownSeconds] = useState<number>(0);
  const [viewMode, setViewMode] = useState<'comparison' | 'tryon_only' | 'reference_only'>('comparison');

  const fileInputRef = useRef<HTMLInputElement>(null);
  const inFlightRef = useRef(false);
  const activeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      activeAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const rawNext = selectedOutfit || activeOutfit || looks[0] || null;
    const next = resolveCanonicalOutfit(rawNext, looks);

    if (!next) {
      setActiveOutfit(null);
      setTryOnImage(null);
      setTryOnAnalysis(null);
      setActiveGarmentId(null);
      return;
    }

    if (next.id !== activeOutfit?.id) {
      setActiveOutfit(next);
      setTryOnImage(next.tryOnImageUrl || null);
      setTryOnAnalysis(next.tryOnAnalysis || null);
      setActiveGarmentId(null);
      setTryOnError(null);
      setTryOnSuccess(null);
    } else {
      // Sync saved image/analysis if updated externally while keeping current state intact
      if (!tryOnImage && next.tryOnImageUrl) {
        setTryOnImage(next.tryOnImageUrl);
      }
      if (!tryOnAnalysis && next.tryOnAnalysis) {
        setTryOnAnalysis(next.tryOnAnalysis);
      }
    }
  }, [selectedOutfit, looks]);

  // Live countdown timer for free image generation cooldown
  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSeconds((prev) => {
        if (prev <= 1) {
          setTryOnError((curr) =>
            curr && curr.toLowerCase().includes('cooling down') ? null : curr
          );
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSeconds]);

  const outfitGarments = useMemo(() => {
    if (!activeOutfit) return [];
    return activeOutfit.itemIds
      .map((id) => wardrobe.find((w) => w.id === id))
      .filter((item): item is WardrobeItem => Boolean(item))
      .sort((a, b) => (CATEGORY_ORDER[a.category] || 9) - (CATEGORY_ORDER[b.category] || 9));
  }, [activeOutfit, wardrobe]);

  const handleSelectOutfit = (outfit: Outfit) => {
    const resolved = resolveCanonicalOutfit(outfit, looks) || outfit;
    setActiveOutfit(resolved);
    onSelectOutfit(resolved);
    setTryOnImage(resolved.tryOnImageUrl || null);
    setTryOnAnalysis(resolved.tryOnAnalysis || null);
    setActiveGarmentId(null);
    setTryOnError(null);
    setTryOnSuccess(null);
  };

  const handleUploadNewReferencePhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setPhotoUploadError(null);

    const mimeLower = (file.type || '').toLowerCase();
    const isAllowedType =
      ALLOWED_UPLOAD_MIME_TYPES.has(mimeLower) ||
      (!mimeLower && ALLOWED_UPLOAD_EXTENSIONS.test(file.name));

    if (!isAllowedType) {
      setPhotoUploadError('Please upload a JPG, PNG, or WEBP photo.');
      return;
    }

    if (file.size > MAX_UPLOAD_FILE_BYTES) {
      setPhotoUploadError('Photo is too large. Please select an image under 10 MB.');
      return;
    }

    try {
      const rawDataUrl = await readFileAsDataUrl(file);
      const optimizedDataUrl = await optimizeImageDataUrl(rawDataUrl, 1280, 0.88);
      onUpdateProfilePhoto(optimizedDataUrl);
      setTryOnError(null);
      setTryOnSuccess(null);
    } catch {
      setPhotoUploadError('Could not load that image file. Please try another JPG, PNG, or WEBP photo.');
    }
  };

  const handleDownloadTryOn = () => {
    if (!tryOnImage || !activeOutfit) return;
    const slug = activeOutfit.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const mimeMatch = tryOnImage.match(/^data:image\/([a-zA-Z0-9.+-]+);base64,/);
    const rawExt = (mimeMatch?.[1] || 'jpeg').toLowerCase();
    const ext = rawExt === 'jpeg' ? 'jpg' : rawExt === 'png' || rawExt === 'webp' ? rawExt : 'jpg';

    const link = document.createElement('a');
    link.href = tryOnImage;
    link.download = `${slug || 'aura-outfit'}-tryon.${ext}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleRunAiTryOn = async () => {
    if (!activeOutfit || isGeneratingTryOn || inFlightRef.current || cooldownSeconds > 0) return;
    if (!profile.fullBodyPhotoUrl) {
      setTryOnError('Please upload your full-body reference photograph first.');
      return;
    }

    inFlightRef.current = true;
    setIsGeneratingTryOn(true);
    setTryOnError(null);
    setPhotoUploadError(null);
    setTryOnSuccess(null);
    setTryOnStatus('Preparing your photo...');

    const stageTimers: number[] = [];
    const controller = new AbortController();
    activeAbortRef.current = controller;
    const requestTimeoutId = window.setTimeout(() => controller.abort(), 65000);

    try {
      const optimizedUserPhoto = await optimizeImageDataUrl(profile.fullBodyPhotoUrl, 1024, 0.86);

      const garmentsText = outfitGarments.map(
        (item) => `${item.name} (${item.primaryColor} ${item.subcategory}${item.material ? `, ${item.material}` : ''})`
      );

      const garmentImagesPayload = await Promise.all(
        outfitGarments.slice(0, 5).map(async (item) => ({
          id: item.id,
          name: item.name,
          category: item.category,
          subcategory: item.subcategory,
          primaryColor: item.primaryColor,
          material: item.material,
          imageBase64: item.imageUrl.startsWith('data:image/')
            ? await optimizeImageDataUrl(item.imageUrl, 768, 0.82)
            : item.imageUrl,
        }))
      );

      setTryOnStatus('Analysing your outfit...');

      stageTimers.push(
        window.setTimeout(() => {
          setTryOnStatus('Generating your try-on image...');
        }, 3000)
      );
      stageTimers.push(
        window.setTimeout(() => {
          setTryOnStatus('Finalising your result...');
        }, 10500)
      );

      const response = await fetch('/api/ai/try-on', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          userPhotoBase64: optimizedUserPhoto,
          outfitTitle: activeOutfit.title,
          outfitDescription: activeOutfit.stylingRationale,
          occasion: activeOutfit.occasion,
          aesthetic: activeOutfit.aesthetic,
          clothingDescriptions: garmentsText,
          garmentImages: garmentImagesPayload,
          userProfileHints: {
            height: profile.height,
            bodyType: profile.bodyType,
            skinUndertone: profile.skinUndertone,
          },
          variationSeed: Date.now() % 1_000_000,
        }),
      });

      setTryOnStatus('Finalising your result...');

      let data: any = null;
      try {
        data = await response.json();
      } catch {
        data = {};
      }

      // Persist fit analysis even if image render hit cooldown (never erasing existing saved image)
      if (data?.tryOnAnalysis) {
        const nextAnalysis = data.tryOnAnalysis as TryOnAnalysis;
        setTryOnAnalysis(nextAnalysis);
        const partialUpdated: Outfit = {
          ...activeOutfit,
          tryOnImageUrl: data.tryOnImageUrl || activeOutfit.tryOnImageUrl || null,
          tryOnAnalysis: nextAnalysis,
        };
        setActiveOutfit(partialUpdated);
        onSelectOutfit(partialUpdated);
        if (looks.some((l) => l.id === activeOutfit.id)) {
          onSaveLook(partialUpdated);
        }
      }

      if (!response.ok) {
        if (typeof data?.retryAfterSeconds === 'number' && data.retryAfterSeconds > 0) {
          setCooldownSeconds(Math.ceil(data.retryAfterSeconds));
        }
        setTryOnError(
          data?.error || 'Unable to generate your try-on image right now. Please try again.'
        );
        return;
      }

      if (typeof data?.tryOnImageUrl === 'string' && data.tryOnImageUrl.startsWith('data:image/')) {
        setTryOnImage(data.tryOnImageUrl);
        const updatedOutfit: Outfit = {
          ...activeOutfit,
          tryOnImageUrl: data.tryOnImageUrl,
          tryOnAnalysis: data.tryOnAnalysis || activeOutfit.tryOnAnalysis || null,
        };
        setActiveOutfit(updatedOutfit);
        onSelectOutfit(updatedOutfit);
        if (looks.some((l) => l.id === activeOutfit.id)) {
          onSaveLook(updatedOutfit);
        }
        const successMsg =
          data.visionUsed === false
            ? 'Virtual try-on image generated and saved. Re-generate later for expanded visual fit notes.'
            : 'Virtual try-on image generated and saved to this look.';
        setTryOnSuccess(successMsg);
        window.setTimeout(() => {
          setTryOnSuccess((curr) => (curr === successMsg ? null : curr));
        }, 5000);
      } else {
        setTryOnError('No valid try-on image was returned. Please click Retry to generate again.');
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setTryOnError('The try-on request timed out. Please click Retry to try again.');
      } else {
        setTryOnError('Could not connect to the try-on server. Please check your connection and try again.');
      }
    } finally {
      window.clearTimeout(requestTimeoutId);
      stageTimers.forEach((id) => window.clearTimeout(id));
      activeAbortRef.current = null;
      inFlightRef.current = false;
      setIsGeneratingTryOn(false);
      setTryOnStatus(null);
    }
  };

  return (
    <div className="space-y-8 pb-16 animate-in fade-in duration-300">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-[var(--aura-border)] pb-6">
        <div>
          <div className="text-xs uppercase tracking-widest text-[var(--aura-text-faint)] mb-1 font-medium">
            Personal AI Fitting Room
          </div>
          <h1 className="font-editorial text-3xl sm:text-4xl font-semibold text-[var(--aura-text-primary)]">
            Virtual Try-On Studio
          </h1>
          <p className="text-xs text-[var(--aura-text-subtle)] mt-1 max-w-xl">
            Upload your full-body photograph and generate an AI try-on preview wearing your selected wardrobe outfit, complete with tailored fit notes.
          </p>
        </div>

        {/* View mode toggle */}
        <div className="grid grid-cols-3 sm:flex items-center gap-1 p-1 bg-[var(--aura-surface)] rounded-full border border-[var(--aura-border)] shadow-xs shrink-0 w-full sm:w-auto">
          <button
            onClick={() => setViewMode('comparison')}
            className={`px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs rounded-full font-medium transition-colors cursor-pointer truncate ${
              viewMode === 'comparison'
                ? 'bg-[var(--aura-btn-primary)] text-[var(--aura-btn-primary-text)]'
                : 'text-[var(--aura-text-muted)] hover:text-[var(--aura-text-primary)]'
            }`}
          >
            Side-by-Side
          </button>
          <button
            onClick={() => setViewMode('tryon_only')}
            className={`px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs rounded-full font-medium transition-colors cursor-pointer truncate ${
              viewMode === 'tryon_only'
                ? 'bg-[var(--aura-btn-primary)] text-[var(--aura-btn-primary-text)]'
                : 'text-[var(--aura-text-muted)] hover:text-[var(--aura-text-primary)]'
            }`}
          >
            Virtual Try-On
          </button>
          <button
            onClick={() => setViewMode('reference_only')}
            className={`px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs rounded-full font-medium transition-colors cursor-pointer truncate ${
              viewMode === 'reference_only'
                ? 'bg-[var(--aura-btn-primary)] text-[var(--aura-btn-primary-text)]'
                : 'text-[var(--aura-text-muted)] hover:text-[var(--aura-text-primary)]'
            }`}
          >
            My Reference
          </button>
        </div>
      </div>

      {/* Outfit Selector Strip */}
      {looks.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-xs text-[var(--aura-text-subtle)]">
            <span className="uppercase tracking-wider font-semibold">
              Select Outfit to Visualize
            </span>
          </div>

          <div className="flex items-center gap-3 overflow-x-auto no-scrollbar pb-2">
            {looks.map((l) => {
              const isCurrent = activeOutfit?.id === l.id;
              const thumb =
                l.tryOnImageUrl ||
                wardrobe.find((w) => l.itemIds.includes(w.id))?.imageUrl ||
                profile.fullBodyPhotoUrl;

              return (
                <button
                  key={l.id}
                  onClick={() => handleSelectOutfit(l)}
                  className={`flex items-center gap-3 p-2.5 rounded-2xl border text-left transition-all shrink-0 cursor-pointer min-w-[205px] sm:min-w-[240px] max-w-[250px] sm:max-w-[280px] ${
                    isCurrent
                      ? 'bg-[var(--aura-surface)] border-[var(--aura-text-primary)] shadow-sm ring-1 ring-[var(--aura-text-primary)]'
                      : 'bg-[var(--aura-surface)]/80 border-[var(--aura-border)] hover:border-[var(--aura-border-strong)]'
                  }`}
                >
                  <div className="w-12 h-12 rounded-xl bg-[var(--aura-canvas)] overflow-hidden shrink-0 flex items-center justify-center">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={l.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <Sparkles className="w-4 h-4 text-[var(--aura-accent)]" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <span className="text-xs font-semibold text-[var(--aura-text-primary)] block truncate">
                      {l.title}
                    </span>
                    <span className="text-[10px] text-[var(--aura-text-faint)] block truncate">
                      {l.occasion} · {l.aesthetic}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Main Studio Viewport */}
      {!activeOutfit ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Reference Upload Box even when no outfit selected */}
          <div className="lg:col-span-5 bg-[var(--aura-surface)] rounded-3xl p-4 sm:p-8 border border-[var(--aura-border)] shadow-xs space-y-4">
            <span className="text-xs uppercase tracking-widest text-[var(--aura-accent)] font-semibold block">
              Step 1 · Reference Silhouette
            </span>
            {profile.fullBodyPhotoUrl ? (
              <div className="space-y-3">
                <div className="relative aspect-3/4 rounded-2xl overflow-hidden bg-[var(--aura-surface-alt)] border border-[var(--aura-border)]">
                  <img
                    src={profile.fullBodyPhotoUrl}
                    alt="User reference silhouette"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </div>
                <button
                  onClick={() => fileInputRef.current?.click()}
                  className="text-xs text-[var(--aura-accent)] hover:underline flex items-center gap-1 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Change Reference Photo</span>
                </button>
              </div>
            ) : (
              <div
                onClick={() => fileInputRef.current?.click()}
                className="aspect-3/4 rounded-2xl border-2 border-dashed border-[var(--aura-border-dashed)] hover:border-[var(--aura-text-faint)] bg-[var(--aura-canvas)] flex flex-col items-center justify-center p-6 text-center cursor-pointer transition-colors space-y-3"
              >
                <div className="w-12 h-12 rounded-full bg-[var(--aura-surface)] flex items-center justify-center text-[var(--aura-accent)] border border-[var(--aura-border)]">
                  <Camera className="w-6 h-6" />
                </div>
                <div>
                  <p className="text-sm font-medium text-[var(--aura-text-primary)]">
                    Upload Full-Body Photo
                  </p>
                  <p className="text-xs text-[var(--aura-text-faint)] mt-1 max-w-xs">
                    Stand in natural lighting so virtual try-on matches your appearance, skin tone, and proportions.
                  </p>
                </div>
              </div>
            )}
            {photoUploadError && (
              <div className="p-3 rounded-xl bg-[var(--aura-surface-warm)] border border-[var(--aura-border-strong)] text-xs text-[var(--aura-text-primary)] flex items-center gap-2">
                <AlertCircle className="w-4 h-4 text-[#A86146] dark:text-[#D98B6F] shrink-0" />
                <span>{photoUploadError}</span>
              </div>
            )}
          </div>

          <div className="lg:col-span-7 bg-[var(--aura-surface)] rounded-3xl p-8 sm:p-12 border border-[var(--aura-border)] shadow-xs text-center space-y-5 flex flex-col items-center justify-center min-h-[360px]">
            <div className="w-12 h-12 rounded-full bg-[var(--aura-canvas)] flex items-center justify-center text-[var(--aura-accent)]">
              <Wand2 className="w-6 h-6" />
            </div>
            <div className="space-y-2 max-w-md">
              <h2 className="font-editorial text-3xl font-semibold text-[var(--aura-text-primary)]">
                Select an Outfit to Try On
              </h2>
              <p className="text-xs text-[var(--aura-text-subtle)] leading-relaxed">
                Generate an outfit in the AI Stylist from your uploaded wardrobe and click "Try On on Me" to generate a full-body image wearing your look.
              </p>
            </div>
            <button
              onClick={onNavigateToStylist}
              className="flex items-center gap-2 px-6 py-3 rounded-full bg-[var(--aura-btn-primary)] hover:bg-[var(--aura-btn-primary-hover)] text-[var(--aura-btn-primary-text)] text-xs uppercase tracking-wider font-semibold transition-all cursor-pointer shadow-sm"
            >
              <Sparkles className="w-4 h-4 text-[var(--aura-accent-gold)]" />
              <span>Open AI Stylist</span>
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          {/* Left Column: Reference & Generated Try-On Image */}
          <div className="lg:col-span-8 bg-[var(--aura-surface)] rounded-3xl p-4 sm:p-8 border border-[var(--aura-border)] shadow-xs space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-1.5 text-xs uppercase tracking-widest text-[var(--aura-accent)] font-semibold">
                  <span>{activeOutfit.occasion}</span>
                  <span aria-hidden="true">·</span>
                  <span>{activeOutfit.aesthetic}</span>
                </div>
                <h2 className="font-editorial text-2xl sm:text-3xl font-semibold text-[var(--aura-text-primary)]">
                  {activeOutfit.title}
                </h2>
              </div>

              <button
                onClick={handleRunAiTryOn}
                disabled={isGeneratingTryOn || !profile.fullBodyPhotoUrl || cooldownSeconds > 0}
                className="flex items-center justify-center gap-2 px-6 py-2.5 rounded-full bg-[var(--aura-btn-primary)] hover:bg-[var(--aura-btn-primary-hover)] text-[var(--aura-btn-primary-text)] text-xs uppercase tracking-wider font-semibold transition-all cursor-pointer shadow-sm disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              >
                {isGeneratingTryOn ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--aura-accent-gold)]" />
                    <span>Generating Try-On...</span>
                  </>
                ) : cooldownSeconds > 0 ? (
                  <>
                    <Clock className="w-3.5 h-3.5 text-[var(--aura-accent-gold)]" />
                    <span className="tabular-nums">Ready in {cooldownSeconds}s</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-3.5 h-3.5 text-[var(--aura-accent-gold)]" />
                    <span>{tryOnImage ? 'Re-Generate Try-On' : 'Generate Try-On'}</span>
                  </>
                )}
              </button>
            </div>

            {/* Success Banner */}
            {tryOnSuccess && (
              <div className="p-3.5 rounded-2xl bg-[var(--aura-canvas)] border border-[#4A7856]/40 dark:border-[#78B588]/40 text-xs text-[var(--aura-text-primary)] flex items-center justify-between gap-3 animate-in fade-in duration-200">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 text-[#4A7856] dark:text-[#78B588] shrink-0" />
                  <span>{tryOnSuccess}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setTryOnSuccess(null)}
                  className="text-[var(--aura-text-faint)] hover:text-[var(--aura-text-primary)] cursor-pointer text-xs"
                  aria-label="Dismiss notification"
                >
                  ✕
                </button>
              </div>
            )}

            {/* Photo Upload Validation Error Banner */}
            {photoUploadError && (
              <div className="p-3.5 rounded-2xl bg-[var(--aura-surface-warm)] border border-[var(--aura-border-strong)] text-xs text-[var(--aura-text-primary)] flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <AlertCircle className="w-4 h-4 text-[#A86146] dark:text-[#D98B6F] shrink-0" />
                  <span>{photoUploadError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setPhotoUploadError(null)}
                  className="text-[var(--aura-text-faint)] hover:text-[var(--aura-text-primary)] cursor-pointer text-xs"
                  aria-label="Dismiss photo upload error"
                >
                  ✕
                </button>
              </div>
            )}

            {/* Cooldown / Error Banner */}
            {tryOnError && (
              <div className="p-3.5 rounded-2xl bg-[var(--aura-surface-warm)] border border-[var(--aura-border-strong)] text-xs text-[var(--aura-text-primary)] flex items-start justify-between gap-3">
                <div className="flex items-start gap-2.5">
                  {cooldownSeconds > 0 ? (
                    <Clock className="w-4 h-4 text-[var(--aura-accent)] shrink-0 mt-0.5" />
                  ) : (
                    <AlertCircle className="w-4 h-4 text-[#A86146] dark:text-[#D98B6F] shrink-0 mt-0.5" />
                  )}
                  <span className="leading-relaxed">
                    {cooldownSeconds > 0 ? (
                      <>
                        Free image generator cooldown active. Ready to render in{' '}
                        <strong className="tabular-nums">{cooldownSeconds}s</strong>.
                      </>
                    ) : (
                      tryOnError
                    )}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleRunAiTryOn}
                  disabled={isGeneratingTryOn || !profile.fullBodyPhotoUrl || cooldownSeconds > 0}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-[var(--aura-surface)] border border-[var(--aura-border-strong)] text-[11px] font-semibold text-[var(--aura-text-primary)] hover:bg-[var(--aura-canvas)] cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <RotateCcw className="w-3 h-3" />
                  <span>{cooldownSeconds > 0 ? `${cooldownSeconds}s` : 'Retry'}</span>
                </button>
              </div>
            )}

            {/* Visual Comparison Canvas */}
            <div
              className={`grid gap-6 items-stretch ${
                viewMode === 'comparison'
                  ? 'grid-cols-1 md:grid-cols-2'
                  : 'grid-cols-1 max-w-md mx-auto'
              }`}
            >
              {/* Panel 1: User Personal Reference Photo */}
              {(viewMode === 'comparison' || viewMode === 'reference_only') && (
                <div className="space-y-3 flex flex-col">
                  <div className="flex items-center justify-between text-xs text-[var(--aura-text-subtle)]">
                    <span className="font-semibold uppercase tracking-wider">
                      Your Reference Silhouette
                    </span>
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      className="text-[var(--aura-accent)] hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <Upload className="w-3 h-3" />
                      <span>{profile.fullBodyPhotoUrl ? 'Change Photo' : 'Upload Photo'}</span>
                    </button>
                  </div>

                  {profile.fullBodyPhotoUrl ? (
                    <div className="relative aspect-3/4 rounded-2xl overflow-hidden bg-[var(--aura-surface-alt)] border border-[var(--aura-border)] group shadow-inner">
                      <img
                        src={profile.fullBodyPhotoUrl}
                        alt="User reference silhouette"
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                      <div className="absolute bottom-3 left-3 right-3 bg-black/65 backdrop-blur-xs text-white p-2.5 rounded-xl text-[11px] flex items-center gap-2">
                        <ShieldCheck className="w-4 h-4 text-[#8AD199] shrink-0" />
                        <span>Reference face, skin tone & proportions</span>
                      </div>
                    </div>
                  ) : (
                    <div
                      onClick={() => fileInputRef.current?.click()}
                      className="aspect-3/4 rounded-2xl border-2 border-dashed border-[var(--aura-border-dashed)] hover:border-[var(--aura-text-faint)] bg-[var(--aura-canvas)] flex flex-col items-center justify-center p-6 text-center cursor-pointer transition-colors space-y-3"
                    >
                      <Camera className="w-8 h-8 text-[var(--aura-accent)]" />
                      <div>
                        <p className="text-sm font-medium text-[var(--aura-text-primary)]">
                          Upload Full-Body Photo
                        </p>
                        <p className="text-xs text-[var(--aura-text-faint)] mt-1">
                          Required to generate your outfit try-on image.
                        </p>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Panel 2: AI Virtual Try-On Generated Image */}
              {(viewMode === 'comparison' || viewMode === 'tryon_only') && (
                <div className="space-y-3 flex flex-col">
                  <div className="flex items-center justify-between text-xs text-[var(--aura-text-subtle)]">
                    <span className="font-semibold uppercase tracking-wider text-[var(--aura-accent)]">
                      AI Virtual Try-On Result
                    </span>
                    {tryOnImage && (
                      <button
                        type="button"
                        onClick={handleDownloadTryOn}
                        className="text-[var(--aura-accent)] hover:underline flex items-center gap-1 cursor-pointer"
                      >
                        <Download className="w-3 h-3" />
                        <span>Download</span>
                      </button>
                    )}
                  </div>

                  <div className="relative aspect-3/4 rounded-2xl overflow-hidden bg-[var(--aura-canvas)] border border-[var(--aura-border)] shadow-inner">
                    {tryOnImage ? (
                      <>
                        <img
                          src={tryOnImage}
                          alt={`Virtual try-on of ${activeOutfit.title}`}
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover animate-in fade-in duration-300"
                        />
                        <div className="absolute bottom-3 left-3 right-3 bg-[var(--aura-surface)]/92 backdrop-blur-xs text-[var(--aura-text-primary)] p-2.5 rounded-xl text-[11px] flex items-center justify-between shadow-xs border border-[var(--aura-border)]">
                          <span className="font-semibold truncate">{activeOutfit.title}</span>
                          <span className="text-[var(--aura-text-faint)] shrink-0 ml-2">
                            {activeOutfit.aesthetic}
                          </span>
                        </div>
                      </>
                    ) : (
                      <div className="absolute inset-0 flex flex-col justify-between p-4 sm:p-5">
                        {/* Subtle preview strip of selected garments waiting to be rendered */}
                        {outfitGarments.length > 0 && (
                          <div className="grid grid-cols-3 gap-2 opacity-85">
                            {outfitGarments.slice(0, 3).map((item) => (
                              <div
                                key={item.id}
                                className="aspect-square rounded-xl overflow-hidden bg-[var(--aura-surface)] border border-[var(--aura-border)]"
                              >
                                <img
                                  src={item.imageUrl}
                                  alt={item.name}
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover"
                                />
                              </div>
                            ))}
                          </div>
                        )}

                        <div className="flex-1 flex flex-col items-center justify-center text-center px-4 space-y-3">
                          <div className="w-11 h-11 rounded-full bg-[var(--aura-surface)] border border-[var(--aura-border)] flex items-center justify-center text-[var(--aura-accent)]">
                            <Sparkles className="w-5 h-5" />
                          </div>
                          <div className="space-y-1">
                            <p className="text-sm font-semibold text-[var(--aura-text-primary)]">
                              Ready to Generate Try-On
                            </p>
                            <p className="text-xs text-[var(--aura-text-subtle)] max-w-[230px] leading-relaxed">
                              {profile.fullBodyPhotoUrl
                                ? 'Click "Generate Try-On" above to create a full-body image wearing these selected pieces.'
                                : 'Upload your full-body reference photo first to generate your try-on image.'}
                            </p>
                          </div>
                        </div>

                        <div className="bg-[var(--aura-surface)]/92 text-[var(--aura-text-primary)] p-2.5 rounded-xl text-[11px] flex items-center justify-between border border-[var(--aura-border)]">
                          <span className="font-semibold truncate">{activeOutfit.title}</span>
                          <span className="text-[var(--aura-text-faint)] shrink-0 ml-2">
                            {activeOutfit.aesthetic}
                          </span>
                        </div>
                      </div>
                    )}

                    {/* Loading overlay */}
                    {isGeneratingTryOn && (
                      <div className="absolute inset-0 z-20 bg-black/65 backdrop-blur-xs flex flex-col items-center justify-center p-6 text-white text-center space-y-3">
                        <Loader2 className="w-8 h-8 animate-spin text-[#C8A876]" />
                        <p className="text-xs tracking-wider uppercase font-semibold max-w-[230px] leading-relaxed">
                          {tryOnStatus || 'Rendering your virtual try-on...'}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Personalized Fitting Consultation Below Generated Image */}
            {tryOnAnalysis && (
              <div className="pt-5 border-t border-[var(--aura-border-light)] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs uppercase tracking-widest text-[var(--aura-accent)] font-semibold">
                    Personalized Fitting Notes
                  </span>
                  {tryOnAnalysis.paletteSwatches && tryOnAnalysis.paletteSwatches.length > 0 && (
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-[var(--aura-text-faint)]">Palette</span>
                      {tryOnAnalysis.paletteSwatches.map((hex, idx) => (
                        <span
                          key={`${hex}-${idx}`}
                          className="w-4 h-4 rounded-full border border-black/15 dark:border-white/20"
                          style={{ backgroundColor: hex }}
                          title={hex}
                        />
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                  <div className="p-4 rounded-2xl bg-[var(--aura-canvas)] border border-[var(--aura-border)] space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[var(--aura-text-primary)] font-semibold">
                      <Layers className="w-3.5 h-3.5 text-[var(--aura-accent)]" />
                      <span>Silhouette & Fit</span>
                    </div>
                    <p className="text-[var(--aura-text-secondary)] leading-relaxed">
                      {tryOnAnalysis.silhouetteFitSummary}
                    </p>
                  </div>

                  <div className="p-4 rounded-2xl bg-[var(--aura-canvas)] border border-[var(--aura-border)] space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[var(--aura-text-primary)] font-semibold">
                      <Palette className="w-3.5 h-3.5 text-[var(--aura-accent)]" />
                      <span>Color & Undertone</span>
                    </div>
                    <p className="text-[var(--aura-text-secondary)] leading-relaxed">
                      {tryOnAnalysis.colorHarmonyNotes}
                    </p>
                  </div>

                  <div className="p-4 rounded-2xl bg-[var(--aura-canvas)] border border-[var(--aura-border)] space-y-1.5">
                    <div className="flex items-center gap-1.5 text-[var(--aura-text-primary)] font-semibold">
                      <Ruler className="w-3.5 h-3.5 text-[var(--aura-accent)]" />
                      <span>Proportion & Drape</span>
                    </div>
                    <p className="text-[var(--aura-text-secondary)] leading-relaxed">
                      {tryOnAnalysis.proportionTips}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Right Column: Outfit Items Breakdown & Styling Advice */}
          <div className="lg:col-span-4 space-y-6">
            <div className="bg-[var(--aura-surface)] rounded-3xl p-5 sm:p-6 border border-[var(--aura-border)] shadow-xs space-y-4">
              <h3 className="font-editorial text-xl font-semibold text-[var(--aura-text-primary)]">
                Garments in this Outfit
              </h3>

              <div className="space-y-2.5">
                {outfitGarments.map((item) => {
                  const isSelected = activeGarmentId === item.id;
                  const pieceCue = tryOnAnalysis?.pieceNotes?.find(
                    (n) => n.itemId === item.id
                  )?.fitCue;

                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() =>
                        setActiveGarmentId((curr) => (curr === item.id ? null : item.id))
                      }
                      className={`w-full text-left flex items-start gap-3 p-2.5 rounded-xl border transition-all cursor-pointer ${
                        isSelected
                          ? 'bg-[var(--aura-surface-warm)] border-[var(--aura-accent)]'
                          : 'bg-[var(--aura-canvas)] border-[var(--aura-border)] hover:border-[var(--aura-border-strong)]'
                      }`}
                    >
                      <img
                        src={item.imageUrl}
                        alt={item.name}
                        referrerPolicy="no-referrer"
                        className="w-12 h-12 rounded-lg object-cover bg-[var(--aura-surface)] shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <span className="text-xs font-semibold text-[var(--aura-text-primary)] block truncate">
                          {item.name}
                        </span>
                        <div className="flex items-center gap-1.5 text-[11px] text-[var(--aura-text-faint)]">
                          <span className="capitalize">{item.subcategory}</span>
                          <span aria-hidden="true">·</span>
                          <span>{item.primaryColor}</span>
                        </div>
                        {pieceCue && (
                          <p className="text-[11px] text-[var(--aura-text-secondary)] mt-1 leading-snug">
                            {pieceCue}
                          </p>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {activeOutfit.beauty && (
              <div className="bg-[var(--aura-surface-alt)] rounded-3xl p-5 sm:p-6 border border-[var(--aura-border)] space-y-3 text-xs">
                <div className="flex items-center gap-2 text-[var(--aura-accent)]">
                  <Sparkle className="w-4 h-4" />
                  <span className="font-semibold uppercase tracking-wider text-[11px]">
                    Stylist Notes for this Look
                  </span>
                </div>

                <div className="space-y-2 text-[var(--aura-text-secondary)]">
                  <p>
                    <strong className="text-[var(--aura-text-primary)]">Makeup:</strong>{' '}
                    {activeOutfit.beauty.makeup.style} with {activeOutfit.beauty.makeup.lips}
                  </p>
                  <p>
                    <strong className="text-[var(--aura-text-primary)]">Hair:</strong>{' '}
                    {activeOutfit.beauty.hair.style}
                  </p>
                  <p>
                    <strong className="text-[var(--aura-text-primary)]">Finishing Touch:</strong>{' '}
                    {activeOutfit.beauty.finishingTouches}
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
        onChange={handleUploadNewReferencePhoto}
        className="hidden"
      />
    </div>
  );
};
