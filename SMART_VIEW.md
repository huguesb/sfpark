# Smart View Feature

## Overview

Smart View provides a simplified, user-focused default experience with:
- **GPS-centered map** (non-blocking permission request)
- **Date-aware street sweeping colors** (shows what's relevant today)
- **Permit zone filtering** (highlight your zone)
- **Simple/Detailed toggle** (switch between focused and full view)

## Features

### 1. GPS Centering

**Non-blocking permission request**: Map loads instantly, GPS centers if available

```javascript
// Requests location in background
app.geolocation.requestLocation().then(coords => {
    if (coords) {
        console.log('GPS location detected and centered');
    } else {
        console.log('GPS not available, using default SF center');
    }
});
```

**Behavior**:
- If user grants permission → Centers on GPS location (zoom 16)
- If user denies permission → Stays on default SF center
- **Never blocks** page load

### 2. Date-Aware Street Sweeping Colors

Instead of showing different colors for each day of the week, Smart View shows colors based on **what's relevant today**:

#### Color Scheme

| Color | Meaning | Example |
|-------|---------|---------|
| 🔴 **Red** | Sweeping today (hasn't happened yet) | Monday 9AM-11AM, current time is Monday 8AM |
| 🟢 **Green** | No sweeping today OR already happened | Tuesday sweeping, but today is Monday |
| 🟡 **Yellow** | Sweeping tomorrow morning | Tomorrow Tuesday 8AM, will affect overnight parking |
| 🟠 **Orange** | No data available | Missing weekday/time data |

#### Logic

**File**: `src/smartView.js` (lines 62-92)

```javascript
getSmartSweepingColor(props) {
    const now = new Date();
    const currentDay = this.getDayAbbrev(now.getDay());  // 'Mon', 'Tue', etc.
    const currentHour = now.getHours() * 100 + now.getMinutes();  // 830 = 8:30 AM

    // Is sweeping today?
    if (sweepDay === currentDay) {
        if (currentHour >= sweepEnd) {
            return '#00ff00';  // Green: Already happened
        } else {
            return '#ff0000';  // Red: Happening today
        }
    }

    // Is sweeping tomorrow morning?
    if (sweepDay === tomorrowDay && sweepStart < 1200) {
        return '#ffff00';  // Yellow: Tomorrow morning (affects overnight parking)
    }

    return '#00ff00';  // Green: Not relevant today
}
```

#### Time Parsing

Handles multiple time formats:
- `"9AM"` → 900
- `"930"` → 930
- `"0930"` → 930
- `"2PM"` → 1400

### 3. Permit Zone Filtering

**Dropdown control**: Select your RPP zone to highlight only that zone

**File**: `src/smartView.js` (lines 143-160)

```javascript
setPermitZone(zone) {
    this.selectedZone = zone || null;

    // Hide all other zones
    layer.eachLayer((sublayer) => {
        const zoneId = sublayer.feature?.properties?.zone;

        if (!this.selectedZone || zoneId === this.selectedZone) {
            sublayer.setStyle({ opacity: 0.7, fillOpacity: 0.2 });  // Show
        } else {
            sublayer.setStyle({ opacity: 0, fillOpacity: 0 });  // Hide
        }
    });
}
```

**Zones available**: A-Z, AA, BB, CC, DD, EE, FF, HV (33 total)

**Use case**:
- You have a Zone G permit
- Select "Zone G" from dropdown
- Only Zone G boundaries shown on map
- Easy to see where you can park with your permit

### 4. Simple/Detailed Toggle

**Two viewing modes**:

#### Simple Mode (Default)
- Shows: Street sweeping (date-aware) + RPP zones (filtered)
- Hides: Parking meters, blue zones
- **Purpose**: Clean, focused view for daily use

#### Detailed Mode
- Shows: All layers (user can toggle)
- Street sweeping: Day-based colors (original)
- RPP zones: All zones visible
- **Purpose**: Full exploration of all data

**Toggle button**: "Switch to Detailed View" / "Switch to Simple View"

## UI Controls

### Smart Controls Panel

Located at top-center of map:

```
┌────────────────────────────────────────────────┐
│  My Permit Zone: [Zone G ▼]  [Detailed View]  │
└────────────────────────────────────────────────┘
```

**File**: `src/smartView.js` (lines 22-46)

```html
<div class="smart-controls">
    <div class="control-group">
        <label>My Permit Zone:</label>
        <select id="rpp-zone-select">
            <option value="">None (Show All)</option>
            <option value="A">Zone A</option>
            ...
        </select>
    </div>
    <div class="control-group">
        <button id="view-toggle">
            Switch to Detailed View
        </button>
    </div>
</div>
```

### CSS Styling

**File**: `styles.css` (lines 477-571)

- White background with rounded corners
- Drop shadow for elevation
- Responsive: Stacks vertically on mobile
- Clean, minimal design

## User Experience Flow

### 1. Page Load

```
1. Map loads (default SF center)
2. GPS request sent (non-blocking)
   ├─ If granted → Map centers on user location
   └─ If denied → Stays on SF center
3. Smart controls appear at top
4. Street sweeping loads with date-aware colors
5. RPP zones load
```

### 2. Typical User Journey

**Scenario**: User has Zone G permit, checking parking for Tuesday

```
1. Opens app
2. GPS centers on their location (Richmond District)
3. Sees smart colors:
   - Red lines: Streets with sweeping today
   - Yellow lines: Streets with sweeping tomorrow morning
   - Green lines: Safe to park
4. Selects "Zone G" from dropdown
5. Only Zone G boundaries shown
6. Can now easily see:
   - Where they can park with permit (Zone G)
   - Which streets have sweeping soon (red/yellow)
```

### 3. Advanced User

```
1. Starts in Simple mode
2. Clicks "Switch to Detailed View"
3. Now sees:
   - All layers available
   - Day-based colors for sweeping
   - All permit zones
4. Can toggle parking meters, blue zones
5. Full exploration mode
```

## Implementation Details

### Mode Management

**File**: `src/smartView.js`

```javascript
class SmartViewController {
    constructor(map, layerManager, uiController) {
        this.currentMode = 'simple';  // Start in simple mode
        this.selectedZone = null;
    }

    toggleView() {
        if (this.currentMode === 'simple') {
            this.currentMode = 'detailed';
            // Switch to day-based colors, show all layers
        } else {
            this.currentMode = 'simple';
            // Switch to smart colors, hide extra layers
        }
    }
}
```

### Color Override

Smart view overrides the original color function:

```javascript
initializeSmartColors() {
    const originalGetColor = this.layerManager.getStreetSweepingColor;

    this.layerManager.getStreetSweepingColor = (props) => {
        if (this.currentMode === 'detailed') {
            return originalGetColor.call(this.layerManager, props);
        }
        return this.getSmartSweepingColor(props);  // Date-aware
    };
}
```

### Layer Refresh

When switching modes, layers need to be re-rendered:

```javascript
refreshStreetSweeping() {
    const layer = this.layerManager.activeLayers.get('streetSweeping');
    if (!layer) return;

    // Re-apply styles with new color function
    layer.eachLayer((sublayer) => {
        const style = this.layerManager.getFeatureStyle('streetSweeping', sublayer.feature);
        sublayer.setStyle(style);
    });
}
```

## Benefits

### For Daily Users

✅ **Instant relevance**: See what matters today, not all days
✅ **Permit awareness**: Quickly identify your zone
✅ **GPS-centered**: No manual navigation needed
✅ **Clean interface**: No clutter, focused information

### For Power Users

✅ **Full data access**: Toggle to detailed mode
✅ **All layers available**: Meters, blue zones, etc.
✅ **Day-by-day view**: Original color scheme
✅ **Flexible**: Switch modes anytime

## Technical Notes

### Date/Time Handling

Uses browser's local time:

```javascript
const now = new Date();
const currentDay = this.getDayAbbrev(now.getDay());  // 0=Sun, 1=Mon, etc.
const currentHour = now.getHours() * 100 + now.getMinutes();  // HHMM
```

**Time zone**: Automatically uses browser's timezone (should be PST/PDT for SF users)

### Performance

- **Smart colors**: Computed on-the-fly (negligible overhead)
- **Zone filtering**: O(n) where n = number of zone polygons (~32)
- **Mode switch**: Re-styles all features (~37K), takes ~100-200ms

### Browser Compatibility

- **GPS**: Requires HTTPS (works on localhost and https:// sites)
- **Date API**: Supported in all modern browsers
- **Select dropdown**: Standard HTML, universal support

## Future Enhancements

### Potential Improvements

1. **Time-based auto-refresh**: Update colors every hour
   ```javascript
   setInterval(() => this.refreshStreetSweeping(), 3600000);  // 1 hour
   ```

2. **Tomorrow view**: Add toggle to see tomorrow's sweeping
   ```javascript
   <button>View Tomorrow</button>
   ```

3. **Custom time**: Let user check specific date/time
   ```html
   <input type="datetime-local" id="check-time">
   ```

4. **Zone persistence**: Remember user's permit zone
   ```javascript
   localStorage.setItem('myZone', selectedZone);
   ```

5. **Multi-zone support**: Users with multiple permits
   ```javascript
   <select multiple>...</select>
   ```

6. **Push notifications**: Alert before street sweeping
   ```javascript
   if ('Notification' in window && sweepingTomorrow) {
       new Notification('Street sweeping tomorrow at 8 AM');
   }
   ```

## Testing

### Manual Tests

1. **GPS centering**:
   - Allow location → Should center on you
   - Deny location → Should stay on SF center

2. **Smart colors (Tuesday 10 AM example)**:
   - Tuesday streets → Red (if sweeping today)
   - Wednesday streets → Yellow (if morning sweeping)
   - Monday/Thu/Fri streets → Green

3. **Zone filtering**:
   - Select Zone A → Only Zone A visible
   - Select "None" → All zones visible

4. **Mode toggle**:
   - Start in Simple → See smart colors
   - Switch to Detailed → See day colors
   - Switch back → See smart colors again

### Expected Console Output

```
Initializing SF Park application...
Map initialized
Data loader initialized
GPS not available, using default SF center
  (or: GPS location detected and centered)
Layer manager initialized
UI controller initialized
Smart view controller initialized
Initializing smart view...
Fetching streetSweeping from network...
Fetching parkingRegulations from network...
✓ Smart view initialized
```

## Conclusion

Smart View transforms the app from a data exploration tool into a **practical daily parking assistant** while maintaining full power-user capabilities through the detailed mode toggle.

**Version**: v15
**Files Added**:
- `src/smartView.js` (new)
- Updates to `src/main.js`, `styles.css`

**Console verification**:
```javascript
// Check if smart view is active
console.log(window.sfParkApp.smartView.currentMode);  // 'simple' or 'detailed'
console.log(window.sfParkApp.smartView.selectedZone);  // null or 'A', 'G', etc.
```
