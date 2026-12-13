export interface Migration {
  version: number;
  statements: string[];
}

/**
 * Append-only, additive migrations. NEVER edit a shipped migration's statements;
 * add a new version instead. Each statement is run individually (portable across
 * the sql.js test adapter and tauri-plugin-sql).
 */
export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    statements: [
      `CREATE TABLE settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        inspector_name TEXT NOT NULL DEFAULT '',
        inspector_address TEXT NOT NULL DEFAULT '',
        inspector_number TEXT NOT NULL DEFAULT '',
        gst_hst_registration_number TEXT NOT NULL DEFAULT '',
        bill_to_name TEXT NOT NULL DEFAULT '',
        bill_to_address TEXT NOT NULL DEFAULT '',
        registered INTEGER NOT NULL DEFAULT 1,
        tax_rate_bp INTEGER NOT NULL DEFAULT 1300,
        default_completed_fee_cents INTEGER NOT NULL DEFAULT 3800,
        default_noshow_fee_cents INTEGER NOT NULL DEFAULT 2500,
        payment_email TEXT NOT NULL DEFAULT '',
        footer_notes TEXT NOT NULL DEFAULT ''
      )`,
      `CREATE TABLE clients (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1
      )`,
      `CREATE TABLE locations (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1
      )`,
      `CREATE TABLE year_counters (
        year INTEGER PRIMARY KEY,
        last_seq INTEGER NOT NULL
      )`,
      `CREATE TABLE invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        year INTEGER NOT NULL,
        seq INTEGER,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','finalized','void')),
        issue_date TEXT NOT NULL DEFAULT '',
        period_start TEXT NOT NULL DEFAULT '',
        period_end TEXT NOT NULL DEFAULT '',
        finalized_at TEXT,
        subtotal_cents INTEGER NOT NULL DEFAULT 0,
        tax_cents INTEGER NOT NULL DEFAULT 0,
        total_cents INTEGER NOT NULL DEFAULT 0,
        snapshot_json TEXT,
        UNIQUE (year, seq)
      )`,
      `CREATE TABLE line_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK (type IN ('completed','noshow')),
        position INTEGER NOT NULL DEFAULT 0,
        inspection_number TEXT NOT NULL DEFAULT '',
        client_id INTEGER REFERENCES clients(id),
        client_name TEXT NOT NULL DEFAULT '',
        location_id INTEGER REFERENCES locations(id),
        location TEXT NOT NULL DEFAULT '',
        date TEXT NOT NULL DEFAULT '',
        vin8 TEXT NOT NULL DEFAULT '',
        mileage_cents INTEGER NOT NULL DEFAULT 0,
        fee_cents INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX idx_line_items_invoice ON line_items(invoice_id)`,
      `CREATE INDEX idx_invoices_year ON invoices(year)`,
      `INSERT INTO settings (id) VALUES (1)`,
    ],
  },
  {
    version: 2,
    statements: [
      `ALTER TABLE settings ADD COLUMN logo_data_url TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 3,
    statements: [
      `ALTER TABLE clients ADD COLUMN name_key TEXT NOT NULL DEFAULT ''`,
      `UPDATE clients
          SET name_key = lower(trim(name)) ||
            CASE
              WHEN (
                SELECT COUNT(*)
                  FROM clients AS older
                 WHERE lower(trim(older.name)) = lower(trim(clients.name))
                   AND older.id < clients.id
              ) = 0
              THEN ''
              ELSE '#' || id
            END`,
      `CREATE UNIQUE INDEX idx_clients_name_key ON clients(name_key)`,
    ],
  },
  {
    version: 4,
    statements: [
      `CREATE TABLE expense_year_counters (
        year INTEGER PRIMARY KEY,
        last_seq INTEGER NOT NULL CHECK (last_seq > 0)
      )`,
      `CREATE TABLE expense_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        year INTEGER NOT NULL,
        seq INTEGER CHECK (seq IS NULL OR seq > 0),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','finalized','void')),
        report_date TEXT NOT NULL DEFAULT '',
        period_start TEXT NOT NULL DEFAULT '',
        period_end TEXT NOT NULL DEFAULT '',
        finalized_at TEXT,
        total_cents INTEGER NOT NULL DEFAULT 0 CHECK (total_cents >= 0),
        snapshot_json TEXT,
        UNIQUE (year, seq)
      )`,
      `CREATE TABLE expense_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        expense_report_id INTEGER NOT NULL REFERENCES expense_reports(id) ON DELETE CASCADE,
        position INTEGER NOT NULL DEFAULT 0,
        date TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        amount_cents INTEGER NOT NULL DEFAULT 0 CHECK (amount_cents >= 0)
      )`,
      `CREATE INDEX idx_expense_reports_year_status ON expense_reports(year, status, report_date)`,
      `CREATE INDEX idx_expense_items_report ON expense_items(expense_report_id, position)`,
    ],
  },
  {
    version: 5,
    statements: [
      `CREATE TABLE approvers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1
      )`,
      `CREATE UNIQUE INDEX idx_approvers_name_key ON approvers(name_key)`,
      `ALTER TABLE line_items ADD COLUMN mileage_approver_id INTEGER REFERENCES approvers(id)`,
      `ALTER TABLE line_items ADD COLUMN mileage_approver_name TEXT NOT NULL DEFAULT ''`,
      `ALTER TABLE line_items ADD COLUMN mileage_approval_date TEXT NOT NULL DEFAULT ''`,
    ],
  },
  {
    version: 6,
    statements: [
      `ALTER TABLE invoices ADD COLUMN draft_revision INTEGER NOT NULL DEFAULT 0`,
    ],
  },
  {
    version: 7,
    statements: [
      `ALTER TABLE expense_items ADD COLUMN category TEXT NOT NULL DEFAULT 'general' CHECK (category IN ('vehicle','general'))`,
      `CREATE TABLE mileage_year_counters (
        year INTEGER PRIMARY KEY,
        last_seq INTEGER NOT NULL CHECK (last_seq > 0)
      )`,
      `CREATE TABLE mileage_reports (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        year INTEGER NOT NULL,
        seq INTEGER CHECK (seq IS NULL OR seq > 0),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','finalized','void')),
        report_date TEXT NOT NULL DEFAULT '',
        period_start TEXT NOT NULL DEFAULT '',
        period_end TEXT NOT NULL DEFAULT '',
        vehicle TEXT NOT NULL DEFAULT '',
        finalized_at TEXT,
        total_km INTEGER NOT NULL DEFAULT 0 CHECK (total_km >= 0),
        snapshot_json TEXT,
        UNIQUE (year, seq)
      )`,
      `CREATE TABLE mileage_trips (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mileage_report_id INTEGER NOT NULL REFERENCES mileage_reports(id) ON DELETE CASCADE,
        position INTEGER NOT NULL DEFAULT 0,
        date TEXT NOT NULL DEFAULT '',
        from_place TEXT NOT NULL DEFAULT '',
        to_place TEXT NOT NULL DEFAULT '',
        purpose TEXT NOT NULL DEFAULT '',
        start_odometer_km INTEGER CHECK (start_odometer_km IS NULL OR start_odometer_km >= 0),
        end_odometer_km INTEGER CHECK (end_odometer_km IS NULL OR end_odometer_km >= 0)
      )`,
      `CREATE INDEX idx_mileage_reports_year_status ON mileage_reports(year, status, report_date)`,
      `CREATE INDEX idx_mileage_trips_report ON mileage_trips(mileage_report_id, position)`,
    ],
  },
  {
    version: 8,
    statements: [
      `CREATE TABLE earlier_invoices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        year INTEGER NOT NULL,
        seq INTEGER NOT NULL CHECK (seq > 0),
        issue_date TEXT NOT NULL DEFAULT '',
        subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
        tax_rate_bp INTEGER NOT NULL CHECK (tax_rate_bp >= 0),
        tax_cents INTEGER NOT NULL CHECK (tax_cents >= 0),
        total_cents INTEGER NOT NULL CHECK (total_cents = subtotal_cents + tax_cents),
        UNIQUE (year, seq)
      )`,
      `CREATE TABLE expense_types (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        category TEXT NOT NULL CHECK (category IN ('vehicle','general')),
        name TEXT NOT NULL,
        name_key TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1
      )`,
      `CREATE UNIQUE INDEX idx_expense_types_category_name_key ON expense_types(category, name_key)`,
      `ALTER TABLE expense_items ADD COLUMN type_id INTEGER REFERENCES expense_types(id)`,
      `CREATE INDEX idx_expense_items_type ON expense_items(type_id)`,
      `INSERT INTO expense_types (category, name, name_key) VALUES
        ('vehicle', 'Fuel', 'fuel'),
        ('vehicle', 'Tires', 'tires'),
        ('vehicle', 'Repairs & maintenance', 'repairs & maintenance'),
        ('vehicle', 'Insurance', 'insurance'),
        ('vehicle', 'Parking & tolls', 'parking & tolls'),
        ('vehicle', 'Licence & registration', 'licence & registration'),
        ('general', 'Computer & equipment', 'computer & equipment'),
        ('general', 'Software & subscriptions', 'software & subscriptions'),
        ('general', 'Phone & internet', 'phone & internet'),
        ('general', 'Office supplies', 'office supplies'),
        ('general', 'Professional fees', 'professional fees')`,
    ],
  },
];
