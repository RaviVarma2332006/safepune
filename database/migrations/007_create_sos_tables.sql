-- ==============================================================================
-- FILE: database/migrations/007_create_sos_tables.sql
-- SafePune - SOS Alerts and Emergency Data
-- ==============================================================================

-- Creates:
-- ENUM types : sos_status
-- Tables     : sos_alerts, emergency_contacts, sos_media_logs

-- 1. Create ENUM for SOS status
DO $$ BEGIN
    CREATE TYPE sos_status AS ENUM ('active', 'resolved', 'false_alarm');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- 2. Core SOS Alerts Table
CREATE TABLE IF NOT EXISTS sos_alerts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    latitude DECIMAL(10, 8) NOT NULL,
    longitude DECIMAL(11, 8) NOT NULL,
    location GEOMETRY(Point, 4326), -- PostGIS spatial column for radius mapping
    status sos_status DEFAULT 'active',
    emergency_services_notified BOOLEAN DEFAULT FALSE,
    resolved_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 3. Emergency Contacts Table (The people notified when SOS triggers)
CREATE TABLE IF NOT EXISTS emergency_contacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES users(id) ON DELETE CASCADE,
    name VARCHAR(100) NOT NULL,
    phone_number VARCHAR(20) NOT NULL,
    relationship VARCHAR(50),
    is_primary BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 4. SOS Media Logs (For audio/video evidence recorded automatically during SOS)
CREATE TABLE IF NOT EXISTS sos_media_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    alert_id UUID REFERENCES sos_alerts(id) ON DELETE CASCADE,
    media_type VARCHAR(50) NOT NULL, -- e.g., 'audio', 'video', 'image'
    media_url TEXT NOT NULL,
    uploaded_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 5. Create Performance Indexes
CREATE INDEX IF NOT EXISTS idx_sos_alerts_user_id ON sos_alerts(user_id);
CREATE INDEX IF NOT EXISTS idx_sos_alerts_status ON sos_alerts(status);
CREATE INDEX IF NOT EXISTS idx_sos_alerts_location ON sos_alerts USING GIST (location);