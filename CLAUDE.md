# Claude Code Notes

## Environment Constraints
- Running in a sandbox - cannot access local servers, private networks, or deploy
- Only modify this repo; may read sibling repos in ~/repos if relevant
- Web search is available

## Development Workflow
- **Never start a local HTTP server** - user cannot access it through the sandbox
- Deploy happens through `wdc` script (see ~/repos/bkp-infra)
- Do not attempt to deploy or access running services directly

## Architecture
- **Backend**: Scheduled data refresh, served statically via nginx. Runs on node "buro"
- **Frontend**: Static HTML/CSS/JS, served statically via nginx. Runs on a VPS
- Data generation: `go build ./cmd/sfpark-gen && ./sfpark-gen` produces `data.json.gz`

## Tech Stack
- Custom map implementation (no Leaflet) - see `src/map/SFParkMap.js`
- Go backend for data processing - see `internal/process/`
- Data format version 3: merged street segments with schedules array
- Float64Array + base64 encoding for coordinates

## Data Format Versioning
- Any change to the data format must be mirrored between frontend and backend
- Bump version number to ensure smooth transition (backend in `cmd/sfpark-gen/main.go`, frontend in `src/dataLoader.js`)

## Testing Changes
- Build Go: `go build ./cmd/sfpark-gen/`
- Regenerate data: `./sfpark-gen`
- User will deploy and test themselves
