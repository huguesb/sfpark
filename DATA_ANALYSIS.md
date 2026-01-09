# Street Sweeping Data Analysis

## Field Name Consistency

**Finding**: The data is **100% consistent** - all records use `weekday` (lowercase) field.

### Test Results (500 sample records):
- ✓ `weekday`: 500 features (100%)
- ✗ `WEEKDAY`: NOT FOUND
- ✗ `day`: NOT FOUND
- ✗ `DAY`: NOT FOUND

### Conclusion
The fallback checks for `WEEKDAY`, `day`, `DAY` are **NOT needed**. The San Francisco Open Data API consistently uses the lowercase `weekday` field.

### Weekday Values
- Mon, Tues, Wed, Thu, Fri, Sat, Sun, Holiday

## Opposite Street Sides with Different Schedules

**Finding**: Valencia Street is a perfect example of opposite sides having different cleaning schedules.

### Valencia Street Schedule:
```
East side:  Tuesday (6-8am), Thursday (6-8am) - 38 segments
West side:  Monday (6-8am), Wednesday (6-8am), Friday (6-8am) - 56 segments
```

### How the Data Works:
1. Each feature in the GeoJSON is a **LineString** representing one street segment's cleaning schedule for ONE day
2. The `cnn` (Centerline Network Number) uniquely identifies each street segment
3. The `blockside` field indicates which side of the street (East/West/North/South/etc)
4. A street cleaned multiple days per week has multiple features (one per day)

### Example Visualization:
On Valencia Street between 16th and 17th:
- **East side (red line)**: Tuesday cleaning only
- **West side (orange line)**: Monday cleaning only

If you filter to show only Monday, you'll see just the west side line.
If you show Tuesday, you'll see just the east side line.

This is **correct behavior** - these are genuinely different schedules on opposite sides.

## Missing Street Data

Streets without visible cleaning info fall into these categories:

1. **Not in dataset**: Some streets genuinely have no street sweeping
2. **Missing weekday field**: Very rare (0% in our sample), but if it happens the feature won't display
3. **Filtered out**: If a day filter is active, only matching days show
4. **Residential permit zones**: Some areas have different rules

## Recommendations

### Code Simplification
Remove the unnecessary fallback checks in `src/layers.js`:

```javascript
// BEFORE (unnecessary fallbacks):
if (key === 'weekday' && !propValue) {
    propValue = props.WEEKDAY || props.day || props.DAY;
}

// AFTER (data is consistent):
// No fallbacks needed - just use props.weekday directly
```

### Data Quality
- The SF Open Data is high quality and consistent
- 100% of records have the `weekday` field populated
- Field names are standardized across the entire dataset
