import React, { useState, useEffect } from 'react';
import {
  CheckCircle,
  Plus,
  Eye,
  Trash2,
  Sparkles,
  Wand2,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  ArrowLeftRight,
  Sun,
  CloudSun,
  Wind,
  Snowflake,
  CloudRain,
  MapPin,
  Search,
  Loader2,
  Calendar as CalendarIcon,
} from 'lucide-react';
import { Outfit, WardrobeItem } from '../../types/wardrobe';
import {
  DayWeatherCondition,
  DayWeatherInfo,
  SavedLocation,
  WEATHER_OPTIONS,
  getWeekDates,
  fetchDailyForecast,
  searchCityCoordinates,
  scoreOutfitForWeather,
  mapConditionToStylistWeather,
} from '../../utils/weather';

interface PlannerViewProps {
  planner: Record<string, string>;
  looks: Outfit[];
  wardrobe: WardrobeItem[];
  onScheduleOutfit: (dayKey: string, lookId: string) => void;
  onUnscheduleOutfit: (dayKey: string) => void;
  onMoveScheduledOutfit: (fromDayKey: string, toDayKey: string) => void;
  onLogOutfitWorn: (itemIds: string[]) => void;
  onSelectForTryOn: (outfit: Outfit) => void;
  onNavigateToStylist: (options?: { weather?: string; targetDateKey?: string }) => void;
}

const WEATHER_STORAGE_KEY = 'aura_planner_weather_v1';

interface StoredWeatherState {
  location: SavedLocation | null;
  overrides: Record<string, DayWeatherCondition>;
}

function getWeatherIcon(condition: DayWeatherCondition) {
  switch (condition) {
    case 'Warm & Sunny':
      return Sun;
    case 'Mild & Breezy':
      return CloudSun;
    case 'Cool & Crisp':
      return Wind;
    case 'Cold & Layered':
      return Snowflake;
    case 'Rainy & Overcast':
      return CloudRain;
  }
}

export const PlannerView: React.FC<PlannerViewProps> = ({
  planner,
  looks,
  wardrobe,
  onScheduleOutfit,
  onUnscheduleOutfit,
  onMoveScheduledOutfit,
  onLogOutfitWorn,
  onSelectForTryOn,
  onNavigateToStylist,
}) => {
  const [weekOffset, setWeekOffset] = useState(0);
  const [selectedDayToAssign, setSelectedDayToAssign] = useState<{
    dateKey: string;
    label: string;
    weather: DayWeatherCondition;
  } | null>(null);
  const [loggedDay, setLoggedDay] = useState<string | null>(null);

  // Drag-and-drop + mobile tap-to-move states
  const [draggedFromKey, setDraggedFromKey] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const [movingFromKey, setMovingFromKey] = useState<string | null>(null);

  // Weather forecast & per-day weather overrides
  const [savedWeatherState, setSavedWeatherState] = useState<StoredWeatherState>(() => {
    try {
      const raw = localStorage.getItem(WEATHER_STORAGE_KEY);
      if (raw) return JSON.parse(raw) as StoredWeatherState;
    } catch {
      // ignore
    }
    return { location: null, overrides: {} };
  });
  const [forecastByDate, setForecastByDate] = useState<Record<string, DayWeatherInfo>>({});
  const [isLoadingWeather, setIsLoadingWeather] = useState(false);
  const [weatherError, setWeatherError] = useState<string | null>(null);
  const [cityQuery, setCityQuery] = useState('');
  const [cityResults, setCityResults] = useState<SavedLocation[]>([]);
  const [isSearchingCity, setIsSearchingCity] = useState(false);
  const [mobileFocusedDateKey, setMobileFocusedDateKey] = useState<string | null>(null);
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1024 : false
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(max-width: 1023px)');
    const update = () => setIsMobileViewport(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, []);

  const weekDays = getWeekDates(weekOffset);
  const firstDay = weekDays[0];
  const lastDay = weekDays[6];
  const weekRangeLabel =
    firstDay.monthShort === lastDay.monthShort
      ? `${firstDay.monthShort} ${firstDay.dayNumber} – ${lastDay.dayNumber}, ${lastDay.date.getFullYear()}`
      : `${firstDay.monthShort} ${firstDay.dayNumber} – ${lastDay.monthShort} ${lastDay.dayNumber}, ${lastDay.date.getFullYear()}`;

  // Persist location & manual weather overrides
  useEffect(() => {
    try {
      localStorage.setItem(WEATHER_STORAGE_KEY, JSON.stringify(savedWeatherState));
    } catch {
      // ignore
    }
  }, [savedWeatherState]);

  // Fetch 14-day forecast if user saved a location
  useEffect(() => {
    if (!savedWeatherState.location) return;
    let active = true;
    setIsLoadingWeather(true);
    setWeatherError(null);
    fetchDailyForecast(
      savedWeatherState.location.latitude,
      savedWeatherState.location.longitude
    )
      .then((data) => {
        if (active) setForecastByDate(data);
      })
      .catch(() => {
        if (active) setWeatherError('Could not refresh live forecast.');
      })
      .finally(() => {
        if (active) setIsLoadingWeather(false);
      });
    return () => {
      active = false;
    };
  }, [savedWeatherState.location]);

  const handleUseMyLocation = () => {
    if (!navigator.geolocation) {
      setWeatherError('Location is not supported by this browser. Search a city instead.');
      return;
    }
    setIsLoadingWeather(true);
    setWeatherError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setSavedWeatherState((prev) => ({
          ...prev,
          location: {
            name: 'Current Location',
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
          },
        }));
      },
      () => {
        setIsLoadingWeather(false);
        setWeatherError('Location permission denied. You can search any city instead.');
      },
      { timeout: 8000 }
    );
  };

  const handleCitySearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cityQuery.trim()) return;
    setIsSearchingCity(true);
    setWeatherError(null);
    try {
      const results = await searchCityCoordinates(cityQuery.trim());
      setCityResults(results);
      if (results.length === 0) {
        setWeatherError('No matching cities found.');
      }
    } catch {
      setWeatherError('City search unavailable right now.');
    } finally {
      setIsSearchingCity(false);
    }
  };

  const getDayWeather = (dateKey: string): DayWeatherInfo => {
    const manual = savedWeatherState.overrides[dateKey];
    const forecast = forecastByDate[dateKey];
    if (manual) {
      return {
        condition: manual,
        tempMax: forecast?.tempMax,
        tempMin: forecast?.tempMin,
        source: 'manual',
      };
    }
    if (forecast) return forecast;
    return { condition: 'Mild & Breezy', source: 'default' };
  };

  const setDayWeatherOverride = (dateKey: string, condition: DayWeatherCondition) => {
    setSavedWeatherState((prev) => ({
      ...prev,
      overrides: {
        ...prev.overrides,
        [dateKey]: condition,
      },
    }));
  };

  const getScheduledOutfitForDay = (dateKey: string, weekday: string): Outfit | null => {
    const lookId = planner[dateKey] || (weekOffset === 0 ? planner[weekday] : undefined);
    if (!lookId) return null;
    return looks.find((l) => l.id === lookId) || null;
  };

  const getPlannerKeyForDay = (dateKey: string, weekday: string): string => {
    if (planner[dateKey]) return dateKey;
    if (weekOffset === 0 && planner[weekday]) return weekday;
    return dateKey;
  };

  const handleWearLogged = (dateKey: string, outfit: Outfit) => {
    onLogOutfitWorn(outfit.itemIds);
    setLoggedDay(dateKey);
    setTimeout(() => setLoggedDay((curr) => (curr === dateKey ? null : curr)), 2000);
  };

  // HTML5 Drag & Drop handlers
  const handleDragStart = (e: React.DragEvent, sourceKey: string) => {
    setDraggedFromKey(sourceKey);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', sourceKey);
  };

  const handleDragOver = (e: React.DragEvent, targetKey: string) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dragOverKey !== targetKey) {
      setDragOverKey(targetKey);
    }
  };

  const handleDrop = (e: React.DragEvent, targetKey: string) => {
    e.preventDefault();
    const sourceKey = draggedFromKey || e.dataTransfer.getData('text/plain');
    if (sourceKey && sourceKey !== targetKey) {
      onMoveScheduledOutfit(sourceKey, targetKey);
    }
    setDraggedFromKey(null);
    setDragOverKey(null);
  };

  const handleDragEnd = () => {
    setDraggedFromKey(null);
    setDragOverKey(null);
  };

  const handleMobileMoveTarget = (targetKey: string) => {
    if (!movingFromKey) return;
    if (movingFromKey !== targetKey) {
      onMoveScheduledOutfit(movingFromKey, targetKey);
    }
    setMovingFromKey(null);
  };

  const visibleDaysOnMobile = mobileFocusedDateKey
    ? weekDays.filter((d) => d.dateKey === mobileFocusedDateKey)
    : weekDays;

  return (
    <div className="space-y-6 sm:space-y-8 pb-16 animate-in fade-in duration-300">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[var(--aura-border)] pb-6">
        <div>
          <div className="text-xs uppercase tracking-widest text-[var(--aura-text-faint)] mb-1 font-medium">
            Weekly Calendar · Weather-Matched Dressing
          </div>
          <h1 className="font-editorial text-3xl sm:text-4xl font-semibold text-[var(--aura-text-primary)]">
            Weekly Outfit Calendar
          </h1>
          <p className="text-xs text-[var(--aura-text-subtle)] mt-1 max-w-2xl">
            Plan dresses and outfits across your 7-day calendar based on each day's weather. Drag and drop cards (or tap Move on mobile) to reschedule anytime.
          </p>
        </div>

        <button
          onClick={() => onNavigateToStylist()}
          className="flex items-center justify-center gap-2 px-5 py-2.5 rounded-full bg-[var(--aura-btn-primary)] text-[var(--aura-btn-primary-text)] text-xs uppercase tracking-wider font-semibold hover:bg-[var(--aura-btn-primary-hover)] transition-all cursor-pointer shadow-xs self-start lg:self-auto"
        >
          <Sparkles className="w-3.5 h-3.5 text-[var(--aura-accent-gold)]" />
          <span>Style New Outfit</span>
        </button>
      </div>

      {/* Calendar Controls + Weather Location Bar */}
      <div className="bg-[var(--aura-surface)] rounded-2xl p-3.5 sm:p-4 border border-[var(--aura-border)] shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3.5">
        {/* Week Navigation */}
        <div className="flex items-center justify-between sm:justify-start gap-2">
          <div className="flex items-center gap-1">
            <button
              onClick={() => {
                setWeekOffset((w) => w - 1);
                setMobileFocusedDateKey(null);
              }}
              className="p-2 rounded-full border border-[var(--aura-border-strong)] text-[var(--aura-text-primary)] hover:bg-[var(--aura-canvas)] cursor-pointer transition-colors"
              aria-label="Previous week"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              onClick={() => {
                setWeekOffset(0);
                setMobileFocusedDateKey(null);
              }}
              className="px-3 py-1.5 rounded-full border border-[var(--aura-border-strong)] text-xs font-medium text-[var(--aura-text-primary)] hover:bg-[var(--aura-canvas)] cursor-pointer transition-colors"
            >
              This Week
            </button>
            <button
              onClick={() => {
                setWeekOffset((w) => w + 1);
                setMobileFocusedDateKey(null);
              }}
              className="p-2 rounded-full border border-[var(--aura-border-strong)] text-[var(--aura-text-primary)] hover:bg-[var(--aura-canvas)] cursor-pointer transition-colors"
              aria-label="Next week"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="flex items-center gap-1.5 text-xs sm:text-sm font-semibold text-[var(--aura-text-primary)] pl-1">
            <CalendarIcon className="w-4 h-4 text-[var(--aura-accent)] shrink-0 hidden sm:block" />
            <span>{weekRangeLabel}</span>
          </div>
        </div>

        {/* Weather Location Picker */}
        <div className="relative flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
          <form onSubmit={handleCitySearch} className="relative flex-1 sm:w-60">
            <Search className="w-3.5 h-3.5 text-[var(--aura-text-faint)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={cityQuery}
              onChange={(e) => setCityQuery(e.target.value)}
              placeholder={
                savedWeatherState.location
                  ? `Forecast: ${savedWeatherState.location.name}`
                  : 'City for 7-day forecast...'
              }
              className="w-full pl-8 pr-16 py-2 text-xs bg-[var(--aura-canvas)] border border-[var(--aura-border-strong)] rounded-full text-[var(--aura-text-primary)] placeholder:text-[var(--aura-text-faint)] focus:outline-none focus:border-[var(--aura-text-primary)]"
            />
            <button
              type="submit"
              disabled={isSearchingCity}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 px-2.5 py-1 rounded-full bg-[var(--aura-surface)] border border-[var(--aura-border)] text-[10px] font-semibold uppercase tracking-wider text-[var(--aura-text-primary)] hover:bg-[var(--aura-surface-hover)] cursor-pointer"
            >
              {isSearchingCity ? '...' : 'Set'}
            </button>
          </form>

          <button
            type="button"
            onClick={handleUseMyLocation}
            disabled={isLoadingWeather}
            className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-full border border-[var(--aura-border-strong)] bg-[var(--aura-canvas)] hover:bg-[var(--aura-surface-hover)] text-xs font-medium text-[var(--aura-text-primary)] transition-colors cursor-pointer shrink-0"
          >
            {isLoadingWeather ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--aura-accent)]" />
            ) : (
              <MapPin className="w-3.5 h-3.5 text-[var(--aura-accent)]" />
            )}
            <span>Use My Location</span>
          </button>

          {/* City search results popover */}
          {cityResults.length > 0 && (
            <div className="absolute top-full left-0 right-0 mt-1.5 z-30 bg-[var(--aura-surface)] border border-[var(--aura-border)] rounded-2xl shadow-xl p-1.5 space-y-1">
              {cityResults.map((loc, idx) => (
                <button
                  key={`${loc.name}-${idx}`}
                  type="button"
                  onClick={() => {
                    setSavedWeatherState((prev) => ({ ...prev, location: loc }));
                    setCityResults([]);
                    setCityQuery('');
                  }}
                  className="w-full text-left px-3 py-2 rounded-xl text-xs text-[var(--aura-text-primary)] hover:bg-[var(--aura-canvas)] cursor-pointer flex items-center gap-2"
                >
                  <MapPin className="w-3.5 h-3.5 text-[var(--aura-accent)] shrink-0" />
                  <span className="truncate">{loc.name}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {weatherError && (
        <div className="px-4 py-2.5 rounded-xl bg-[var(--aura-surface-warm)] border border-[var(--aura-border)] text-xs text-[var(--aura-text-secondary)] flex items-center justify-between">
          <span>{weatherError}</span>
          <button
            onClick={() => setWeatherError(null)}
            className="text-[var(--aura-text-faint)] hover:text-[var(--aura-text-primary)] cursor-pointer ml-2"
          >
            ✕
          </button>
        </div>
      )}

      {/* Move banner when tap-to-move is active (especially helpful on mobile/touch) */}
      {movingFromKey && (
        <div className="px-4 py-3 rounded-2xl bg-[var(--aura-surface-warm)] border border-[var(--aura-accent)] flex items-center justify-between gap-3 text-xs">
          <span className="text-[var(--aura-text-primary)] font-medium">
            Tap any day card below to move or swap this outfit.
          </span>
          <button
            onClick={() => setMovingFromKey(null)}
            className="px-3 py-1 rounded-full bg-[var(--aura-surface)] border border-[var(--aura-border-strong)] text-[var(--aura-text-primary)] font-medium cursor-pointer shrink-0"
          >
            Cancel Move
          </button>
        </div>
      )}

      {/* Mobile 7-Day Strip Filter (phones & narrow viewports) */}
      <div className="lg:hidden space-y-2">
        <div className="flex items-center justify-between text-[11px] text-[var(--aura-text-subtle)]">
          <span className="uppercase tracking-wider font-semibold">Tap a day to focus</span>
          {mobileFocusedDateKey && (
            <button
              onClick={() => setMobileFocusedDateKey(null)}
              className="text-[var(--aura-accent)] font-semibold cursor-pointer"
            >
              Show All 7 Days
            </button>
          )}
        </div>
        <div className="grid grid-cols-7 gap-1.5">
          {weekDays.map((d) => {
            const hasOutfit = Boolean(getScheduledOutfitForDay(d.dateKey, d.weekday));
            const dayW = getDayWeather(d.dateKey);
            const WIcon = getWeatherIcon(dayW.condition);
            const isSelected = mobileFocusedDateKey === d.dateKey;

            return (
              <button
                key={d.dateKey}
                type="button"
                onClick={() =>
                  setMobileFocusedDateKey((curr) => (curr === d.dateKey ? null : d.dateKey))
                }
                className={`py-2 px-1 rounded-xl border flex flex-col items-center gap-1 transition-all cursor-pointer ${
                  isSelected
                    ? 'bg-[var(--aura-btn-primary)] text-[var(--aura-btn-primary-text)] border-[var(--aura-btn-primary)]'
                    : d.isToday
                      ? 'bg-[var(--aura-surface)] border-[var(--aura-accent)] text-[var(--aura-text-primary)]'
                      : 'bg-[var(--aura-surface)] border-[var(--aura-border)] text-[var(--aura-text-primary)]'
                }`}
              >
                <span className="text-[10px] uppercase opacity-75">{d.shortDay}</span>
                <span className="text-xs font-semibold tabular-nums">{d.dayNumber}</span>
                <WIcon className="w-3 h-3 opacity-80" />
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    hasOutfit
                      ? isSelected
                        ? 'bg-[var(--aura-btn-primary-text)]'
                        : 'bg-[var(--aura-accent)]'
                      : 'bg-transparent'
                  }`}
                />
              </button>
            );
          })}
        </div>
      </div>

      {/* 7-Day Weekly Calendar Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3.5">
        {(isMobileViewport ? visibleDaysOnMobile : weekDays).map(
          ({ dateKey, weekday, shortDay, dayNumber, monthShort, isToday }) => {
            const scheduledOutfit = getScheduledOutfitForDay(dateKey, weekday);
            const activeKey = getPlannerKeyForDay(dateKey, weekday);
            const dayWeather = getDayWeather(dateKey);
            const WeatherIcon = getWeatherIcon(dayWeather.condition);
            const isDropHighlighted = dragOverKey === dateKey;
            const isBeingDragged = draggedFromKey === activeKey;
            const isMovingSource = movingFromKey === activeKey;
            const isMoveTarget = Boolean(movingFromKey && movingFromKey !== activeKey);

            const previewImg = scheduledOutfit
              ? scheduledOutfit.tryOnImageUrl ||
                wardrobe.find((w) => scheduledOutfit.itemIds.includes(w.id))?.imageUrl ||
                null
              : null;

            const weatherFit = scheduledOutfit
              ? scoreOutfitForWeather(scheduledOutfit, wardrobe, dayWeather.condition)
              : null;

            return (
              <div
                key={dateKey}
                onDragOver={(e) => handleDragOver(e, dateKey)}
                onDragLeave={() => {
                  if (dragOverKey === dateKey) setDragOverKey(null);
                }}
                onDrop={(e) => handleDrop(e, dateKey)}
                onClick={() => {
                  if (isMoveTarget) handleMobileMoveTarget(dateKey);
                }}
                className={`rounded-2xl p-3.5 flex flex-col justify-between border transition-all min-h-[260px] ${
                  isDropHighlighted || isMoveTarget
                    ? 'ring-2 ring-[var(--aura-accent)] bg-[var(--aura-surface-warm)] border-[var(--aura-accent)] cursor-pointer'
                    : scheduledOutfit
                      ? 'bg-[var(--aura-surface)] border-[var(--aura-border)] shadow-xs'
                      : 'bg-[var(--aura-canvas)] border-dashed border-[var(--aura-border-strong)]'
                } ${isToday && !isDropHighlighted ? 'ring-1 ring-[var(--aura-accent)]/50' : ''} ${
                  isBeingDragged || isMovingSource ? 'opacity-60' : ''
                }`}
              >
                {/* Calendar Day + Weather Header */}
                <div className="border-b border-[var(--aura-border-light)] pb-2.5 mb-3 space-y-2">
                  <div className="flex items-start justify-between gap-1">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-editorial text-lg font-semibold text-[var(--aura-text-primary)] leading-none">
                          {shortDay}
                        </span>
                        <span className="text-xs font-medium text-[var(--aura-text-subtle)] tabular-nums">
                          {monthShort} {dayNumber}
                        </span>
                      </div>
                      {isToday && (
                        <span className="text-[10px] uppercase tracking-wider font-semibold text-[var(--aura-accent)] block mt-0.5">
                          Today
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1 text-[11px] font-medium text-[var(--aura-text-secondary)] shrink-0">
                      <WeatherIcon className="w-3.5 h-3.5 text-[var(--aura-accent)]" />
                      {dayWeather.tempMax !== undefined && (
                        <span className="tabular-nums">{dayWeather.tempMax}°</span>
                      )}
                    </div>
                  </div>

                  {/* Per-Day Weather Condition Selector */}
                  <select
                    value={dayWeather.condition}
                    onClick={(e) => e.stopPropagation()}
                    onChange={(e) =>
                      setDayWeatherOverride(dateKey, e.target.value as DayWeatherCondition)
                    }
                    aria-label={`Weather for ${weekday} ${monthShort} ${dayNumber}`}
                    className="w-full px-2 py-1 text-[11px] rounded-lg bg-[var(--aura-surface-alt)] border border-[var(--aura-border)] text-[var(--aura-text-secondary)] focus:outline-none cursor-pointer"
                  >
                    {WEATHER_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {opt}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Day Content: Scheduled Dress/Outfit OR Empty Drop/Assign Slot */}
                <div className="flex-1 flex flex-col justify-between">
                  {isMoveTarget ? (
                    <div className="flex-1 flex flex-col items-center justify-center py-8 text-center">
                      <ArrowLeftRight className="w-5 h-5 text-[var(--aura-accent)] mb-2" />
                      <span className="text-xs font-semibold text-[var(--aura-text-primary)]">
                        {scheduledOutfit ? 'Tap to Swap Here' : 'Tap to Move Here'}
                      </span>
                    </div>
                  ) : scheduledOutfit ? (
                    <div
                      draggable
                      onDragStart={(e) => handleDragStart(e, activeKey)}
                      onDragEnd={handleDragEnd}
                      className="space-y-2.5 flex-1 flex flex-col justify-between cursor-grab active:cursor-grabbing"
                    >
                      <div className="space-y-2.5">
                        <div className="aspect-square rounded-xl overflow-hidden bg-[var(--aura-surface-alt)] relative group flex items-center justify-center">
                          {previewImg ? (
                            <img
                              src={previewImg}
                              alt={scheduledOutfit.title}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover pointer-events-none"
                            />
                          ) : (
                            <Sparkles className="w-6 h-6 text-[var(--aura-text-faint)]" />
                          )}

                          {/* Drag handle indicator */}
                          <div
                            className="hidden lg:flex absolute top-2 left-2 p-1 rounded-md bg-black/50 text-white/90 backdrop-blur-xs opacity-70 group-hover:opacity-100 transition-opacity"
                            title="Drag to reschedule"
                          >
                            <GripVertical className="w-3.5 h-3.5" />
                          </div>

                          {/* Desktop hover quick actions */}
                          <div className="hidden lg:flex absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity items-center justify-center gap-2">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onSelectForTryOn(scheduledOutfit);
                              }}
                              className="p-1.5 rounded-full bg-[var(--aura-surface)] text-[var(--aura-text-primary)] shadow cursor-pointer"
                              title="Try On"
                            >
                              <Eye className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onUnscheduleOutfit(activeKey);
                              }}
                              className="p-1.5 rounded-full bg-[var(--aura-surface)] text-[#A86146] dark:text-[#D98B6F] shadow cursor-pointer"
                              title="Remove from day"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div>
                          <span className="text-[10px] text-[var(--aura-text-faint)] uppercase tracking-wider block font-medium truncate">
                            {scheduledOutfit.occasion}
                          </span>
                          <h4 className="text-xs font-semibold text-[var(--aura-text-primary)] line-clamp-1">
                            {scheduledOutfit.title}
                          </h4>
                          {weatherFit && (
                            <p className="text-[10px] text-[var(--aura-accent)] mt-0.5 line-clamp-1">
                              {weatherFit.label}
                            </p>
                          )}
                        </div>
                      </div>

                      {/* Card Footer Actions (accessible on both mobile touch & desktop) */}
                      <div className="space-y-1.5 pt-1">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleWearLogged(dateKey, scheduledOutfit);
                            }}
                            className="flex-1 py-1.5 rounded-lg bg-[var(--aura-canvas)] hover:bg-[var(--aura-surface-hover)] text-[var(--aura-text-primary)] text-[11px] font-medium transition-colors flex items-center justify-center gap-1 cursor-pointer"
                          >
                            <CheckCircle className="w-3 h-3 text-[#4A7856] dark:text-[#78B588]" />
                            <span>{loggedDay === dateKey ? 'Logged' : 'Log Worn'}</span>
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMovingFromKey((curr) => (curr === activeKey ? null : activeKey));
                            }}
                            className="p-1.5 rounded-lg bg-[var(--aura-canvas)] hover:bg-[var(--aura-surface-hover)] text-[var(--aura-text-secondary)] transition-colors cursor-pointer"
                            title="Move or swap day"
                          >
                            <ArrowLeftRight className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectForTryOn(scheduledOutfit);
                            }}
                            className="lg:hidden p-1.5 rounded-lg bg-[var(--aura-canvas)] hover:bg-[var(--aura-surface-hover)] text-[var(--aura-text-secondary)] transition-colors cursor-pointer"
                            title="Try On"
                          >
                            <Eye className="w-3.5 h-3.5" />
                          </button>

                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onUnscheduleOutfit(activeKey);
                            }}
                            className="lg:hidden p-1.5 rounded-lg bg-[var(--aura-canvas)] hover:bg-[var(--aura-surface-hover)] text-[#A86146] dark:text-[#D98B6F] transition-colors cursor-pointer"
                            title="Remove"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="flex-1 flex flex-col items-center justify-center text-center py-4 space-y-2.5">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedDayToAssign({
                            dateKey,
                            label: `${weekday}, ${monthShort} ${dayNumber}`,
                            weather: dayWeather.condition,
                          })
                        }
                        className="flex flex-col items-center justify-center gap-1.5 p-2 text-xs text-[var(--aura-text-faint)] hover:text-[var(--aura-text-primary)] cursor-pointer"
                      >
                        <div className="w-8 h-8 rounded-full bg-[var(--aura-surface)] border border-[var(--aura-border-strong)] flex items-center justify-center text-[var(--aura-text-faint)]">
                          <Plus className="w-4 h-4" />
                        </div>
                        <span className="font-medium text-[11px]">Assign Outfit</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          onNavigateToStylist({
                            weather: mapConditionToStylistWeather(dayWeather.condition),
                            targetDateKey: dateKey,
                          })
                        }
                        className="text-[10px] font-semibold text-[var(--aura-accent)] hover:underline cursor-pointer"
                      >
                        Style for {dayWeather.condition.split('&')[0].trim()} →
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          }
        )}
      </div>

      {/* Modal to Assign Weather-Matched Outfit to Day */}
      {selectedDayToAssign && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/50 backdrop-blur-xs">
          <div className="w-full max-w-lg bg-[var(--aura-surface)] rounded-t-2xl sm:rounded-2xl p-5 sm:p-6 shadow-2xl border border-[var(--aura-border)] space-y-4 max-h-[88vh] flex flex-col">
            <div className="flex items-start justify-between border-b border-[var(--aura-border)] pb-3 gap-3">
              <div>
                <h3 className="font-editorial text-xl font-semibold text-[var(--aura-text-primary)]">
                  Outfit for {selectedDayToAssign.label}
                </h3>
                <p className="text-xs text-[var(--aura-text-subtle)] mt-0.5">
                  Weather: <strong className="text-[var(--aura-accent)]">{selectedDayToAssign.weather}</strong>
                </p>
              </div>
              <button
                onClick={() => setSelectedDayToAssign(null)}
                className="text-[var(--aura-text-faint)] hover:text-[var(--aura-text-primary)] cursor-pointer p-1"
              >
                ✕
              </button>
            </div>

            {looks.length === 0 ? (
              <div className="py-8 text-center space-y-4">
                <p className="text-xs text-[var(--aura-text-subtle)] max-w-xs mx-auto leading-relaxed">
                  No saved outfits yet. Generate an outfit matched to{' '}
                  <strong>{selectedDayToAssign.weather}</strong> directly in AI Stylist.
                </p>
                <button
                  onClick={() => {
                    const target = selectedDayToAssign;
                    setSelectedDayToAssign(null);
                    onNavigateToStylist({
                      weather: mapConditionToStylistWeather(target.weather),
                      targetDateKey: target.dateKey,
                    });
                  }}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[var(--aura-btn-primary)] text-[var(--aura-btn-primary-text)] text-xs uppercase tracking-wider font-semibold hover:bg-[var(--aura-btn-primary-hover)] transition-colors cursor-pointer"
                >
                  <Wand2 className="w-3.5 h-3.5 text-[var(--aura-accent-gold)]" />
                  <span>Style for {selectedDayToAssign.weather}</span>
                </button>
              </div>
            ) : (
              <>
                <div className="overflow-y-auto space-y-2.5 flex-1 p-0.5">
                  {[...looks]
                    .map((l) => ({
                      look: l,
                      fit: scoreOutfitForWeather(l, wardrobe, selectedDayToAssign.weather),
                    }))
                    .sort((a, b) => b.fit.score - a.fit.score)
                    .map(({ look: l, fit }) => {
                      const thumb =
                        l.tryOnImageUrl ||
                        wardrobe.find((w) => l.itemIds.includes(w.id))?.imageUrl ||
                        null;

                      return (
                        <div
                          key={l.id}
                          onClick={() => {
                            onScheduleOutfit(selectedDayToAssign.dateKey, l.id);
                            setSelectedDayToAssign(null);
                          }}
                          className="flex items-center gap-3 p-3 rounded-xl border border-[var(--aura-border)] hover:border-[var(--aura-text-primary)] cursor-pointer transition-colors bg-[var(--aura-canvas)]"
                        >
                          <div className="w-12 h-12 rounded-lg overflow-hidden bg-[var(--aura-surface)] shrink-0 flex items-center justify-center">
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
                          <div className="flex-1 min-w-0">
                            <span className="text-xs font-semibold text-[var(--aura-text-primary)] block truncate">
                              {l.title}
                            </span>
                            <span className="text-[11px] text-[var(--aura-text-subtle)] block truncate">
                              {l.occasion} · {l.aesthetic}
                            </span>
                            <span className="text-[10px] text-[var(--aura-accent)] block truncate mt-0.5">
                              {fit.label}
                            </span>
                          </div>
                          <span className="text-xs font-semibold text-[var(--aura-accent)] shrink-0">
                            Select →
                          </span>
                        </div>
                      );
                    })}
                </div>

                <div className="pt-2 border-t border-[var(--aura-border)] flex justify-between items-center">
                  <span className="text-[11px] text-[var(--aura-text-faint)]">
                    Want a fresh option?
                  </span>
                  <button
                    onClick={() => {
                      const target = selectedDayToAssign;
                      setSelectedDayToAssign(null);
                      onNavigateToStylist({
                        weather: mapConditionToStylistWeather(target.weather),
                        targetDateKey: target.dateKey,
                      });
                    }}
                    className="text-xs font-semibold text-[var(--aura-accent)] hover:underline cursor-pointer"
                  >
                    Style for {selectedDayToAssign.weather} →
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
