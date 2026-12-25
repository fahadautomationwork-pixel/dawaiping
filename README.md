# DawaiPing

- Pharmacy Login PIN: `1234`
- Admin Verification PIN: `9999`

## Run
1. `npm install`
2. `node server.js`
3. Open `http://localhost:3000/` (Citizen) and `http://localhost:3000/pharmacy` (Pharmacy)
### Map & Location Note
- Uses browser geolocation when permitted; if blocked or unavailable on local/admin setups, falls back to Karachi (`data/pharmacies.json`) so the radar remains usable.