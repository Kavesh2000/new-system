// script.js

// Initialize SQLite database
let db;
const initDb = () => {
    if (window.SQL) {
        db = new window.SQL.Database();
        const dbData = localStorage.getItem('db');
        if (dbData) {
            db = new window.SQL.Database(new Uint8Array(JSON.parse(dbData)));
        }
        // Check if table exists and has correct schema
        let needsRecreate = false;
        try {
            const result = db.exec("PRAGMA table_info(tickets)");
            if (result.length > 0) {
                const columns = result[0].values.length;
                if (columns < 16) {
                    needsRecreate = true;
                }
            } else {
                needsRecreate = true;
            }
        } catch (e) {
            needsRecreate = true;
        }
        
        if (needsRecreate) {
            db.run("DROP TABLE IF EXISTS tickets");
            db.run("CREATE TABLE tickets (id TEXT PRIMARY KEY, name TEXT, email TEXT, fromDept TEXT, ticketType TEXT, toDept TEXT, issueType TEXT, description TEXT, status TEXT, priority TEXT, escalated TEXT, attachment TEXT, timestamp TEXT, category TEXT DEFAULT 'Request', sla_due TEXT, assigned_to TEXT)");
        }
    } else {
        console.warn('SQL.js not loaded, using localStorage fallback');
    }
};

// ===== AUTOMATED TICKET SYSTEM =====
// Automated Agent Assignment System
const AGENT_ASSIGNMENTS = {
    'Customer Service': ['Agent-CS-001', 'Agent-CS-002', 'Agent-CS-003'],
    'IT': ['Agent-IT-001', 'Agent-IT-002', 'Agent-IT-003'],
    'Finance': ['Agent-FIN-001', 'Agent-FIN-002', 'Agent-FIN-003'],
    'Security': ['Agent-SEC-001', 'Agent-SEC-002', 'Agent-SEC-003'],
    'Operations': ['Agent-OPS-001', 'Agent-OPS-002', 'Agent-OPS-003'],
    'Risk & Compliance': ['Agent-RC-001', 'Agent-RC-002', 'Agent-RC-003'],
    'Internal Audit': ['Agent-IA-001', 'Agent-IA-002', 'Agent-IA-003'],
    'Management': ['Agent-MGT-001', 'Agent-MGT-002', 'Agent-MGT-003'],
    'Data Analysis': ['Agent-DA-001', 'Agent-DA-002', 'Agent-DA-003'],
    'Legal': ['Agent-LE-001', 'Agent-LE-002']
};

// Agent load tracking for load-balanced assignment
const agentLoadMap = {};

// Function to generate ticket ID - AUTOMATIC
function generateTicketId() {
    const counter = parseInt(localStorage.getItem('ticketCounter') || '10000') + 1;
    localStorage.setItem('ticketCounter', String(counter));
    return counter;
}

// Function to get current timestamp - AUTOMATIC
function getCurrentTimestamp() {
    return new Date().toISOString();
}

// Function to auto-assign priority based on issue type and category
function autoAssignPriority(issueType, category) {
    const criticalIssues = ['Security Incident', 'Password Reset', 'Suspicious Activity', 'System Down', 'Data Breach', 'Access Control'];
    const highIssues = ['Access Request', 'Hardware Problem', 'Network Issue', 'Payment Issue', 'Compliance Check'];
    const mediumIssues = ['Software Issue', 'Account Opening', 'Loan Inquiry', 'Process Issue', 'Report Request'];
    
    if (criticalIssues.includes(issueType)) return 'P1';
    if (highIssues.includes(issueType)) return 'P2';
    if (mediumIssues.includes(issueType)) return 'P3';
    
    if (category === 'Incident') return 'P2';
    if (category === 'Problem') return 'P3';
    if (category === 'Change') return 'P4';
    
    return 'P4';
}

// Async function to auto-assign user from department with least tickets
async function autoAssignAgentAsync(department) {
    try {
        // Fetch users from backend filtered by department
        const resp = await fetch('/api/users');
        if (!resp.ok) throw new Error('Failed to fetch users');
        const data = await resp.json();
        let users = (data.users || []).filter(u => (u.department || '').toLowerCase() === department.toLowerCase());
        
        if (users.length === 0) {
            // Fallback to hardcoded agents if no users found
            const agents = AGENT_ASSIGNMENTS[department] || AGENT_ASSIGNMENTS['Customer Service'];
            let selectedAgent = agents[0];
            let minLoad = agentLoadMap[selectedAgent] || 0;
            for (let agent of agents) {
                const load = agentLoadMap[agent] || 0;
                if (load < minLoad) {
                    minLoad = load;
                    selectedAgent = agent;
                }
            }
            agentLoadMap[selectedAgent] = (agentLoadMap[selectedAgent] || 0) + 1;
            return selectedAgent;
        }
        
        // Count tickets for each user from localStorage
        const allTickets = JSON.parse(localStorage.getItem('tickets') || '[]');
        const userTicketCounts = {};
        users.forEach(u => {
            const ticketCount = allTickets.filter(t => (t.assigned_to === u.full_name || t.assigned_to === u.email || t.assignedTo === u.id)).length;
            userTicketCounts[u.email] = ticketCount;
        });
        
        // Find user with least tickets
        let selectedUser = users[0];
        let minTickets = userTicketCounts[users[0].email] || 0;
        for (let user of users) {
            const count = userTicketCounts[user.email] || 0;
            if (count < minTickets) {
                minTickets = count;
                selectedUser = user;
            }
        }
        
        console.log(`Assigned ticket to ${selectedUser.full_name || selectedUser.email} with ${minTickets} tickets`);
        return selectedUser.full_name || selectedUser.email || selectedUser.id;
    } catch (err) {
        console.warn('Error in async assignment, falling back:', err);
        const agents = AGENT_ASSIGNMENTS[department] || AGENT_ASSIGNMENTS['Customer Service'];
        let selectedAgent = agents[0];
        let minLoad = agentLoadMap[selectedAgent] || 0;
        for (let agent of agents) {
            const load = agentLoadMap[agent] || 0;
            if (load < minLoad) {
                minLoad = load;
                selectedAgent = agent;
            }
        }
        agentLoadMap[selectedAgent] = (agentLoadMap[selectedAgent] || 0) + 1;
        return selectedAgent;
    }
}

// --- Background sync for local tickets ---
// Read localStorage tickets array
function getLocalStorageTickets() {
    const raw = localStorage.getItem('tickets');
    return raw ? JSON.parse(raw) : [];
}

// Mark a local ticket as synced
function markLocalTicketSynced(id) {
    const tickets = getLocalStorageTickets();
    const idx = tickets.findIndex(t => t.id === id);
    if (idx !== -1) {
        tickets[idx].synced = true;
        localStorage.setItem('tickets', JSON.stringify(tickets));
    }
}

// Try to sync local unsynced tickets to server. Will attempt POST then PUT as fallback.
async function syncLocalTickets() {
    const tickets = getLocalStorageTickets();
    if (!tickets || tickets.length === 0) return;
    for (const t of tickets) {
        if (t.synced) continue;
        try {
            const res = await fetch('/api/tickets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(t) });
            const data = await res.json().catch(() => null);
            if (res.ok && data && data.success) {
                markLocalTicketSynced(t.id);
                continue;
            }
            // If POST failed due to duplicate, try PUT to update
            const putRes = await fetch('/api/tickets/' + encodeURIComponent(t.id), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(t) });
            const putData = await putRes.json().catch(() => null);
            if (putRes.ok && putData && putData.success) {
                markLocalTicketSynced(t.id);
            }
        } catch (err) {
            // network error — leave unsynced, will retry later
            console.warn('Sync error for ticket', t.id, err && err.message);
        }
    }
}

// --- Claims & Disbursements sync ---
function getLocalClaims() {
    const raw = localStorage.getItem('expenseClaims');
    return raw ? JSON.parse(raw) : [];
}

function markLocalClaimSynced(id) {
    const arr = getLocalClaims();
    const idx = arr.findIndex(c => c.id === id);
    if (idx !== -1) { arr[idx].synced = true; localStorage.setItem('expenseClaims', JSON.stringify(arr)); }
}

async function syncLocalClaims() {
    const claims = getLocalClaims();
    for (const c of claims) {
        if (c.synced) continue;
        try {
            const res = await fetch('/api/claims', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(c) });
            const data = await res.json().catch(() => null);
            if (res.ok && data && data.success) {
                markLocalClaimSynced(c.id);
            }
        } catch (err) {
            console.warn('Claim sync error', c.id, err && err.message);
        }
    }
}

function getLocalDisbursements() {
    const raw = localStorage.getItem('claimDisbursements');
    return raw ? JSON.parse(raw) : [];
}

function markLocalDisbursementSynced(id) {
    const arr = getLocalDisbursements();
    const idx = arr.findIndex(d => d.id === id);
    if (idx !== -1) { arr[idx].synced = true; localStorage.setItem('claimDisbursements', JSON.stringify(arr)); }
}

async function syncLocalDisbursements() {
    const disbs = getLocalDisbursements();
    for (const d of disbs) {
        if (d.synced) continue;
        try {
            const res = await fetch('/api/disbursements', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(d) });
            const data = await res.json().catch(() => null);
            if (res.ok && data && data.success) {
                markLocalDisbursementSynced(d.id);
            }
        } catch (err) {
            console.warn('Disbursement sync error', d.id, err && err.message);
        }
    }
}

// Start periodic sync: on load, focus, and interval
function startBackgroundSync(intervalMs = 30000) {
    // attempt once immediately
    syncLocalTickets();
    syncLocalClaims();
    syncLocalDisbursements();
    // periodic
    setInterval(syncLocalTickets, intervalMs);
    setInterval(syncLocalClaims, intervalMs);
    setInterval(syncLocalDisbursements, intervalMs);
    // also when window gains focus or regains network
    window.addEventListener('focus', syncLocalTickets);
    window.addEventListener('online', syncLocalTickets);
}

// start background sync when app loads
try { startBackgroundSync(30000); } catch (e) {}

// Legacy synchronous function (for backward compatibility)
function autoAssignAgent(department) {
    const agents = AGENT_ASSIGNMENTS[department] || AGENT_ASSIGNMENTS['Customer Service'];
    
    // Get agent with lowest load
    let selectedAgent = agents[0];
    let minLoad = agentLoadMap[selectedAgent] || 0;
    
    for (let agent of agents) {
        const load = agentLoadMap[agent] || 0;
        if (load < minLoad) {
            minLoad = load;
            selectedAgent = agent;
        }
    }
    
    // Increment agent load
    agentLoadMap[selectedAgent] = (agentLoadMap[selectedAgent] || 0) + 1;
    
    return selectedAgent;
}

// Function to route ticket to correct department
function routeTicketToDepartment(issueType, fromDept) {
    const routing = {
        'Account Opening': 'Customer Service',
        'Loan Inquiry': 'Customer Service',
        'Transaction Issue': 'Customer Service',
        'General Inquiry': 'Customer Service',
        'Software Issue': 'IT',
        'Hardware Problem': 'IT',
        'Network Issue': 'IT',
        'Access Request': 'IT',
        'System Down': 'IT',
        'Payment Issue': 'Finance',
        'Statement Request': 'Finance',
        'Fee Inquiry': 'Finance',
        'Account Balance': 'Finance',
        'Budget Question': 'Finance',
        'Suspicious Activity': 'Security',
        'Password Reset': 'Security',
        'Access Control': 'Security',
        'Security Incident': 'Security',
        'Data Breach': 'Security',
        'Process Issue': 'Operations',
        'Documentation': 'Operations',
        'Schedule Change': 'Operations',
        'Resource Request': 'Operations',
        'Facilities': 'Operations',
        'Compliance Check': 'Risk & Compliance',
        'Risk Assessment': 'Risk & Compliance',
        'Audit Request': 'Risk & Compliance',
        'Policy Question': 'Risk & Compliance',
        'Audit Finding': 'Internal Audit',
        'Process Review': 'Internal Audit',
        'Compliance Issue': 'Internal Audit',
        'Report Request': 'Internal Audit',
        'Contract Review': 'Legal',
        'Legal Advice': 'Legal',
        'Compliance Matter': 'Legal',
        'Strategic Issue': 'Management',
        'Performance Review': 'Management',
        'Executive Request': 'Management',
        'Report Generation': 'Data Analysis',
        'Data Query': 'Data Analysis',
        'Analytics Request': 'Data Analysis',
        'Dashboard Issue': 'Data Analysis'
    };
    
    return routing[issueType] || fromDept || 'Customer Service';
}

initDb();

// SLA Configuration
const SLA_CONFIG = {
    'P1': 1 * 60 * 60 * 1000, // 1 hour
    'P2': 4 * 60 * 60 * 1000, // 4 hours
    'P3': 24 * 60 * 60 * 1000, // 24 hours
    'P4': 72 * 60 * 60 * 1000  // 72 hours
};

// Calculate SLA due date
function calculateSLADue(priority, timestamp) {
    const slaMs = SLA_CONFIG[priority] || SLA_CONFIG['P4'];
    return new Date(new Date(timestamp).getTime() + slaMs).toISOString();
}

// Get SLA status
function getSLAStatus(ticket) {
    if (!ticket.sla_due) return { status: 'unknown', timeLeft: 0 };
    const now = new Date();
    const due = new Date(ticket.sla_due);
    const diff = due - now;
    if (diff < 0) return { status: 'breach', timeLeft: Math.abs(diff) };
    if (diff < 60 * 60 * 1000) return { status: 'warning', timeLeft: diff }; // < 1 hour
    return { status: 'good', timeLeft: diff };
}

// Format time remaining
function formatTimeRemaining(ms) {
    const hours = Math.floor(ms / (1000 * 60 * 60));
    const minutes = Math.floor((ms % (1000 * 60 * 60)) / (1000 * 60));
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
}

// ===== RBAC: Department -> Module Roles =====
// Modules: ticketing, finance, audit, reporting, config, inventory, purchases, users, iam, pam, security-incident, vulnerability, policy-compliance, security-dashboard, data-integration, data-warehouse, analytics-bi, data-governance, password-reset
const RBAC = {
    'IT': { ticketing: 'owner', finance: 'none', audit: 'none', reporting: 'full', config: 'full', inventory: 'owner', purchases: 'none', users: 'full', 'password-reset': 'owner' },
    'IT / ICT': { ticketing: 'owner', finance: 'none', audit: 'none', reporting: 'full', config: 'full', inventory: 'owner', purchases: 'none', users: 'full', 'password-reset': 'owner' },
    'Finance': { ticketing: 'user', finance: 'owner', audit: 'none', reporting: 'full', config: 'none', inventory: 'none', purchases: 'none' },
    'Operations': { ticketing: 'user', finance: 'none', audit: 'none', reporting: 'full', config: 'none', inventory: 'none', purchases: 'none' },
    'Risk & Compliance': { ticketing: 'read', finance: 'none', audit: 'owner', reporting: 'full', config: 'none', inventory: 'none', purchases: 'none' },
    'Internal Audit': { ticketing: 'read', finance: 'read', audit: 'full', reporting: 'full', config: 'none', inventory: 'none', purchases: 'none' },
    'Customer Service': { ticketing: 'user', finance: 'none', audit: 'none', reporting: 'limited', config: 'none', inventory: 'none', purchases: 'none' },
    'HR': { ticketing: 'user', finance: 'none', audit: 'none', reporting: 'limited', config: 'none', inventory: 'none', purchases: 'none', hr: 'owner' },
    'Management': { ticketing: 'read', finance: 'read', audit: 'read', reporting: 'full', config: 'none', inventory: 'none', purchases: 'none', hr: 'read', hod: 'owner' },
    'Security': { ticketing: 'read', finance: 'none', audit: 'read', reporting: 'full', config: 'none', inventory: 'none', purchases: 'none', iam: 'owner', pam: 'owner', 'security-incident': 'owner', vulnerability: 'owner', 'policy-compliance': 'owner', 'security-dashboard': 'full' },
    'Legal': { ticketing: 'user', finance: 'none', audit: 'none', reporting: 'limited', config: 'none' },
    'Data Analysis': { ticketing: 'read', finance: 'read', audit: 'read', reporting: 'full', config: 'none', inventory: 'none', purchases: 'none', 'data-integration': 'owner', 'data-warehouse': 'owner', 'analytics-bi': 'owner', 'data-governance': 'owner' },
    'Customer': { ticketing: 'user' },
    'admin': { ticketing: 'owner', finance: 'owner', audit: 'full', reporting: 'full', config: 'full', inventory: 'full', purchases: 'full', 'password-reset': 'owner' }
};

function getDeptKey(dept) {
    if (!dept) return 'none';
    if (RBAC[dept]) return dept;
    // normalize some common values
    const d = dept.toLowerCase();
    if (d.includes('it')) return 'IT';
    if (d.includes('finance')) return 'Finance';
    if (d.includes('operations')) return 'Operations';
    if (d.includes('risk')) return 'Risk & Compliance';
    if (d.includes('audit')) return 'Internal Audit';
    if (d.includes('branch') || d.includes('support') || d.includes('customer')) return 'Customer Service';
    if (d.includes('management')) return 'Management';
    if (d.includes('hr')) return 'HR';
    if (d.includes('security')) return 'Security';
    if (d.includes('data') && d.includes('analysis')) return 'Data Analysis';
    if (d === 'admin') return 'admin';
    return dept;
}

function hasModuleAccess(moduleName, requiredLevel='read'){
    const deptRaw = localStorage.getItem('userDept');
    const dept = getDeptKey(deptRaw);
    // 'users', 'admin', 'purchases' modules have restricted access
    if (moduleName === 'users' || moduleName === 'admin' || moduleName === 'purchases') {
        return dept === 'admin' || dept === 'IT' || dept === 'IT / ICT';
    }

    const role = (RBAC[dept] && RBAC[dept][moduleName]) || 'none';

    const order = { 'none':0, 'limited':1, 'read':2, 'user':3, 'owner':4, 'full':5 };
    return order[role] >= order[requiredLevel];
}

// Function to save db to localStorage
function saveDbToStorage() {
    if (db) {
        localStorage.setItem('db', JSON.stringify(Array.from(db.export())));
    }
}

// Function to auto-assign department based on issue type
function autoAssignDepartment(issueType) {
    const assignments = {
        'account': 'Finance',
        'transaction': 'Finance',
        'security': 'Security',
        'loan': 'Finance',
        'IT Support': 'IT',
        'HR Issues': 'Customer Service',
        'Facilities': 'Operations',
        'Internal Process': 'Operations',
        'other': 'Customer Service'
    };
    return assignments[issueType] || 'Customer Service';
}

// Function to get issue types based on department
function getIssueTypes(department) {
    const issueTypes = {
        'Customer Service': ['Account Opening', 'Loan Inquiry', 'Transaction Issue', 'General Inquiry', 'Other'],
        'IT': ['Software Issue', 'Hardware Problem', 'Network Issue', 'Access Request', 'System Down', 'Other'],
        'Finance': ['Payment Issue', 'Statement Request', 'Fee Inquiry', 'Account Balance', 'Budget Question', 'Other'],
        'Security': ['Suspicious Activity', 'Password Reset', 'Access Control', 'Security Incident', 'Data Breach', 'Other'],
        'Operations': ['Process Issue', 'Documentation', 'Schedule Change', 'Resource Request', 'Facilities', 'Other'],
        'Risk & Compliance': ['Compliance Check', 'Risk Assessment', 'Audit Request', 'Policy Question', 'Other'],
        'Internal Audit': ['Audit Finding', 'Process Review', 'Compliance Issue', 'Report Request', 'Other'],
        'Management': ['Strategic Issue', 'Performance Review', 'Budget Question', 'Executive Request', 'Other'],
        'Data Analysis': ['Report Generation', 'Data Query', 'Analytics Request', 'Dashboard Issue', 'Other']
    };
    
    return issueTypes[department] || issueTypes['Customer Service'];
}

// Function to populate issue types based on department
function populateIssueTypes(department) {
    const issueTypeSelect = document.getElementById('issueType');
    if (!issueTypeSelect) return;
    
    issueTypeSelect.innerHTML = '<option value="" class="text-gray-900">Select an issue</option>';
    const options = getIssueTypes(department || 'Customer Service');
    options.forEach(issueType => {
        const opt = document.createElement('option');
        opt.value = issueType;
        opt.textContent = issueType;
        opt.className = 'text-gray-900';
        issueTypeSelect.appendChild(opt);
    });
}

// Function to update UI based on department
function updateUIForDepartment(dept) {
    populateIssueTypes(dept);
}

// Function to update a ticket
function updateTicket(id, updates) {
    // Update via API
    fetch(`/api/tickets/${id}`, {
        method: 'PUT',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(updates)
    })
    .then(response => response.json())
    .then(data => {
        if (data.success) {
            console.log('Ticket updated successfully');
            // Refresh the display if we're on a tickets page
            if (document.getElementById('ticketsContainer')) {
                displayTickets();
            } else if (document.getElementById('adminTicketsContainer')) {
                displayAdminTickets();
            }
        } else {
            console.error('Failed to update ticket:', data.message);
        }
    })
    .catch(error => {
        console.error('Error updating ticket:', error);
        // Fallback to local update
        if (db) {
            const setParts = [];
            const values = [];
            for (const key in updates) {
                setParts.push(`${key} = ?`);
                values.push(updates[key]);
            }
            values.push(id);
            db.run(`UPDATE tickets SET ${setParts.join(', ')} WHERE id = ?`, values);
            saveDbToStorage();
        } else {
            // Fallback
            const tickets = getTickets();
            const index = tickets.findIndex(t => t.id === id);
            if (index !== -1) {
                tickets[index] = { ...tickets[index], ...updates };
                localStorage.setItem('tickets', JSON.stringify(tickets));
            }
        }
    });
    logAudit('Update Ticket', id, localStorage.getItem('userDept') || 'Unknown');
}

// Function to save ticket to database - AUTOMATED FIELDS
function saveTicket(ticket) {
    // Ensure automatic fields are set
    if (!ticket.id) ticket.id = generateTicketId();
    if (!ticket.timestamp) ticket.timestamp = getCurrentTimestamp();
    if (!ticket.priority) ticket.priority = autoAssignPriority(ticket.issueType, ticket.category || 'Request');
    if (!ticket.toDept) ticket.toDept = routeTicketToDepartment(ticket.issueType, ticket.fromDept);
    if (!ticket.assigned_to) ticket.assigned_to = autoAssignAgent(ticket.toDept);
    if (!ticket.sla_due) ticket.sla_due = calculateSLADue(ticket.priority, ticket.timestamp);
    if (!ticket.status) ticket.status = 'Open';
    
    // Helper to save locally (localStorage + SQL.js if present)
    function saveLocalRecord(tkt, synced) {
        // write to localStorage for offline queue and UI
        const local = localStorage.getItem('tickets');
        const arr = local ? JSON.parse(local) : [];
        const idx = arr.findIndex(x => x.id === tkt.id);
        const entry = { ...tkt, synced: !!synced };
        if (idx !== -1) arr[idx] = entry; else arr.push(entry);
        localStorage.setItem('tickets', JSON.stringify(arr));

        // also write to in-memory SQL.js DB if available (best-effort)
        if (db) {
            try {
                db.run(`INSERT OR REPLACE INTO tickets (id, timestamp, priority, to_dept, assigned_to, sla_due, status, escalated, name, email, from_dept, ticket_type, issue_type, description, attachment, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)` , [
                    tkt.id, tkt.timestamp, tkt.priority, tkt.toDept, tkt.assigned_to || null, tkt.sla_due || null, tkt.status, tkt.escalated, tkt.name, tkt.email, tkt.fromDept, tkt.ticketType, tkt.issueType, tkt.description, tkt.attachment, tkt.category || 'Request'
                ]);
                saveDbToStorage();
            } catch (e) {
                // ignore SQL.js write errors
                console.warn('Local SQL write failed:', e && e.message);
            }
        }
    }

    // Attempt to POST to server; if it fails, keep local copy and mark unsynced
    fetch('/api/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ticket)
    }).then(resp => resp.json())
    .then(data => {
        if (data && data.success) {
            saveLocalRecord(ticket, true);
        } else {
            console.warn('Server rejected ticket, saving locally as unsynced:', data && data.message);
            saveLocalRecord(ticket, false);
        }
    }).catch(err => {
        console.warn('Server unreachable, saved ticket locally (unsynced):', err && err.message);
        saveLocalRecord(ticket, false);
    });

    logAudit('Create Ticket', ticket.id, ticket.fromDept);
}

// Function to get tickets from database
function getTickets() {
    if (db) {
        const result = db.exec("SELECT * FROM tickets");
        if (result.length > 0) {
            const rows = result[0].values;
            const columns = result[0].columns;
            return rows.map(row => {
                const ticket = {};
                columns.forEach((col, i) => ticket[col] = row[i]);
                return ticket;
            });
        }
        return [];
    } else {
        // Fallback
        const tickets = localStorage.getItem('tickets');
        return tickets ? JSON.parse(tickets) : [];
    }
}

// Function to display tickets for admin
function displayAdminTickets() {
    const container = document.getElementById('adminTicketsContainer');
    const noTickets = document.getElementById('noTicketsAdmin');
    
    // Fetch tickets from API
    fetch('/api/tickets')
        .then(response => response.json())
        .then(data => {
            if (data.success) {
                const tickets = data.tickets;

                if (tickets.length === 0) {
                    noTickets.style.display = 'block';
                    container.innerHTML = '';
                    return;
                }

                noTickets.style.display = 'none';
                container.innerHTML = tickets.map(ticket => {
                    let statusClass = '';
                    if (ticket.status === 'Open') statusClass = 'text-blue-600';
                    else if (ticket.status === 'In Progress') statusClass = 'text-amber-600';
                    else if (ticket.status === 'Closed') statusClass = 'text-gray-600';
                    return `
                    <div class="bg-white p-6 rounded-lg shadow-md ${ticket.escalated === 'Yes' ? 'border-l-4 border-red-500' : ''}">
                        <h3 class="text-xl font-bold mb-2 text-gray-900">Ticket ID: ${ticket.id} ${ticket.escalated === 'Yes' ? '<span class="text-red-500">(Escalated)</span>' : ''}</h3>
                        <p><strong>Name:</strong> ${ticket.name}</p>
                        <p><strong>Email:</strong> ${ticket.email}</p>
                        <p><strong>From:</strong> ${ticket.fromDept}</p>
                        <p><strong>Ticket Type:</strong> ${ticket.ticketType}</p>
                        <p><strong>Issue Type:</strong> ${ticket.issueType}</p>
                        <p><strong>Description:</strong> ${ticket.description}</p>
                        <p><strong>Priority:</strong> ${ticket.priority}</p>
                        ${ticket.attachment ? `<p><strong>Attachments:</strong> ${ticket.attachment}</p>` : ''}
                        <p><strong>Status:</strong> 
                            <select class="status-select bg-white border border-gray-300 rounded-md text-gray-900 px-2 py-1 ${statusClass}" data-id="${ticket.id}">
                                <option value="Open" ${ticket.status === 'Open' ? 'selected' : ''}>Open</option>
                                <option value="In Progress" ${ticket.status === 'In Progress' ? 'selected' : ''}>In Progress</option>
                                <option value="Closed" ${ticket.status === 'Closed' ? 'selected' : ''}>Closed</option>
                            </select>
                        </p>
                        <p><strong>Assigned To:</strong> 
                            <select class="dept-select bg-white border border-gray-300 rounded-md text-gray-900 px-2 py-1" data-id="${ticket.id}">
                                <option value="Customer Service" ${ticket.toDept === 'Customer Service' ? 'selected' : ''}>Customer Service</option>
                                <option value="IT" ${ticket.toDept === 'IT' ? 'selected' : ''}>IT</option>
                                <option value="Finance" ${ticket.toDept === 'Finance' ? 'selected' : ''}>Finance</option>
                                <option value="Security" ${ticket.toDept === 'Security' ? 'selected' : ''}>Security</option>
                                <option value="Operations" ${ticket.toDept === 'Operations' ? 'selected' : ''}>Operations</option>
                                <option value="Risk & Compliance" ${ticket.toDept === 'Risk & Compliance' ? 'selected' : ''}>Risk & Compliance</option>
                                <option value="Internal Audit" ${ticket.toDept === 'Internal Audit' ? 'selected' : ''}>Internal Audit</option>
                                <option value="Management" ${ticket.toDept === 'Management' ? 'selected' : ''}>Management</option>
                                <option value="Data Analysis" ${ticket.toDept === 'Data Analysis' ? 'selected' : ''}>Data Analysis</option>
                            </select>
                        </p>
                        <p><strong>Submitted:</strong> ${new Date(ticket.timestamp).toLocaleString()}</p>
                    </div>
                `}).join('');

                // Add event listeners for changes
                document.querySelectorAll('.status-select').forEach(select => {
                    select.addEventListener('change', function() {
                        const id = this.getAttribute('data-id');
                        updateTicket(id, { status: this.value });
                    });
                });

                document.querySelectorAll('.dept-select').forEach(select => {
                    select.addEventListener('change', function() {
                        const id = this.getAttribute('data-id');
                        updateTicket(id, { toDept: this.value });
                    });
                });
            } else {
                console.error('Failed to load tickets:', data.message);
                if (container) container.innerHTML = '<div class="text-gray-900">Failed to load tickets</div>';
            }
        })
        .catch(error => {
            console.error('Error loading tickets:', error);
            if (container) container.innerHTML = '<div class="text-gray-900">Error loading tickets</div>';
        });
}

// Handle form submission
if (document.getElementById('ticketForm')) {
    // Handle user type selection
    document.getElementById('customerBtn').addEventListener('click', function() {
        document.getElementById('fromDept').value = 'Customer';
        document.getElementById('userTypeSelection').classList.add('hidden');
        document.getElementById('ticketFormContainer').classList.remove('hidden');
        updateUIForUserType('Customer');
    });

    document.getElementById('internalBtn').addEventListener('click', function() {
        document.getElementById('deptSelection').classList.remove('hidden');
    });

    document.getElementById('proceedBtn').addEventListener('click', function() {
        const selectedDept = document.getElementById('fromDeptSelect').value;
        document.getElementById('fromDept').value = selectedDept;
        document.getElementById('userTypeSelection').classList.add('hidden');
        document.getElementById('deptSelection').classList.add('hidden');
        document.getElementById('ticketFormContainer').classList.remove('hidden');
        updateUIForUserType(selectedDept);
    });

    // Show/hide To Department based on Ticket Type
    document.getElementById('ticketType').addEventListener('change', function() {
        // Always show toDept now
    });

    document.getElementById('ticketForm').addEventListener('submit', function(e) {
        e.preventDefault();

        const name = document.getElementById('name').value;
        const email = document.getElementById('email').value;
        let fromDept = document.getElementById('fromDept').value;
        const ticketType = document.getElementById('ticketType').value;
        let toDept = document.getElementById('toDept').value;
        const issueType = document.getElementById('issueType').value;
        const description = document.getElementById('description').value;
        const attachmentInput = document.getElementById('attachment');
        const attachment = attachmentInput.files.length > 0 ? Array.from(attachmentInput.files).map(f => f.name).join(', ') : '';
        const priority = document.getElementById('priority').value;

        if (!fromDept) fromDept = 'Customer';

        // Auto-assign toDept if not set
        if (!toDept) {
            if (ticketType === 'Request' && fromDept === 'Customer Service') {
                // For Customer Service requests, toDept should be selected, but if not, default
                toDept = autoAssignDepartment(issueType);
            } else {
                toDept = autoAssignDepartment(issueType);
            }
        }

        const ticket = {
            id: generateTicketId(),
            name,
            email,
            fromDept,
            ticketType,
            toDept,
            issueType,
            description,
            status: 'Open',
            priority,
            escalated: 'No',
            attachment,
            timestamp: new Date().toISOString()
        };

        saveTicket(ticket);

        alert('Ticket submitted successfully! ID: ' + ticket.id + ' - Assigned to: ' + toDept);
        document.getElementById('ticketForm').reset();
        document.getElementById('toDeptContainer').style.display = 'none';

        // Reset to initial state
        setTimeout(() => {
            document.getElementById('ticketFormContainer').classList.add('hidden');
            document.getElementById('userTypeSelection').classList.remove('hidden');
            document.getElementById('deptSelection').classList.add('hidden');
        }, 3000);

        // Simulate automated response
        setTimeout(() => {
            alert('Automated Response: Thank you for submitting your ticket. It has been automatically assigned to ' + toDept + ' and our system has provided an initial response.');
        }, 1000);
    });
}

// Function to download CSV
function downloadCSV() {
    // Fetch tickets from API
    fetch('/api/tickets')
        .then(response => response.json())
        .then(data => {
            if (data.success) {
                const tickets = data.tickets;
                if (tickets.length === 0) {
                    alert('No tickets to export.');
                    return;
                }

                const headers = ['ID', 'Name', 'Email', 'From Department', 'Ticket Type', 'To Department', 'Issue Type', 'Description', 'Status', 'Priority', 'Escalated', 'Attachment', 'Timestamp'];
                const csvContent = [
                    headers.join(','),
                    ...tickets.map(ticket => [
                        ticket.id,
                        `"${ticket.name}"`,
                        `"${ticket.email}"`,
                        `"${ticket.fromDept}"`,
                        `"${ticket.ticketType}"`,
                        `"${ticket.toDept}"`,
                        `"${ticket.issueType}"`,
                        `"${ticket.description.replace(/"/g, '""')}"`,
                        `"${ticket.status}"`,
                        `"${ticket.priority}"`,
                        `"${ticket.escalated}"`,
                        `"${ticket.attachment}"`,
                        `"${ticket.timestamp}"`
                    ].join(','))
                ].join('\n');

                const blob = new Blob([csvContent], { type: 'text/csv' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = 'tickets_report.csv';
                a.click();
                URL.revokeObjectURL(url);
            } else {
                alert('Failed to load tickets for export.');
            }
        })
        .catch(error => {
            console.error('Error loading tickets for export:', error);
            alert('Error loading tickets for export.');
        });
}

// Function to display tickets for users (filtered by department) - ROLE-BASED VISIBILITY
function displayTickets(searchTerm = '', statusFilter = '', priorityFilter = '', categoryFilter = '') {
    const container = document.getElementById('ticketsContainer');
    const noTickets = document.getElementById('noTickets');
    
    const isDark = document.body.classList.contains('dark-theme');
    
    // Fetch tickets from API
    fetch('/api/tickets')
        .then(response => response.json())
        .then(data => {
            if (data.success) {
                const tickets = data.tickets;
                const userDept = localStorage.getItem('userDept');
                
                // Enforce RBAC for ticketing
                if (!hasModuleAccess('ticketing','read')) {
                    if (container) container.innerHTML = '<div class="bg-white/10 backdrop-blur-md rounded-xl p-8 text-center"><i class="fas fa-lock text-4xl text-white/50 mb-4"></i><p class="text-white">Access Denied</p></div>';
                    if (noTickets) noTickets.style.display = 'none';
                    return;
                }

                let filteredTickets;
                const deptKey = getDeptKey(userDept);
                const role = (RBAC[deptKey] && RBAC[deptKey].ticketing) || 'none';
                
                // Role-based visibility filtering
                if (deptKey === 'admin' || role === 'owner' || role === 'full') {
                    // Admin/Owner sees all tickets
                    filteredTickets = tickets;
                } else if (role === 'user') {
                    // Users see tickets assigned to their dept or created by them
                    filteredTickets = tickets.filter(ticket => ticket.toDept === userDept || ticket.fromDept === userDept);
                } else if (role === 'read' || role === 'limited') {
                    // Read-only role sees all (if read) or only assigned (if limited)
                    filteredTickets = role === 'read' ? tickets : tickets.filter(ticket => ticket.toDept === userDept);
                } else {
                    filteredTickets = [];
                }

                // Apply filters
                if (searchTerm) {
                    filteredTickets = filteredTickets.filter(ticket =>
                        ticket.id.toLowerCase().includes(searchTerm.toLowerCase()) ||
                        ticket.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
                        ticket.description.toLowerCase().includes(searchTerm.toLowerCase()) ||
                        (ticket.assigned_to && ticket.assigned_to.toLowerCase().includes(searchTerm.toLowerCase()))
                    );
                }
                if (statusFilter) {
                    filteredTickets = filteredTickets.filter(ticket => ticket.status === statusFilter);
                }
                if (priorityFilter) {
                    filteredTickets = filteredTickets.filter(ticket => ticket.priority === priorityFilter);
                }
                if (categoryFilter) {
                    filteredTickets = filteredTickets.filter(ticket => ticket.category === categoryFilter);
                }

                // Update stats
                updateTicketStats(filteredTickets);

                if (filteredTickets.length === 0) {
                    noTickets.style.display = 'block';
                    container.innerHTML = '';
                    return;
                }

                noTickets.style.display = 'none';
                // CLEAN VERTICAL LIST DISPLAY
                container.innerHTML = filteredTickets
                    .sort((a, b) => {
                        // Sort by priority (P1 first) then by timestamp (newest first)
                        const priorityOrder = { 'P1': 1, 'P2': 2, 'P3': 3, 'P4': 4 };
                        const aPriority = priorityOrder[a.priority] || 4;
                        const bPriority = priorityOrder[b.priority] || 4;
                        if (aPriority !== bPriority) return aPriority - bPriority;
                        return new Date(b.timestamp) - new Date(a.timestamp);
                    })
                    .map(ticket => {
                        const sla = getSLAStatus(ticket);
                        const priorityClass = `priority-${ticket.priority}`;
                        const slaClass = sla.status === 'breach' ? 'sla-breach' : sla.status === 'warning' ? 'sla-warning' : 'sla-good';
                        const statusColor = ticket.status === 'Open' ? (isDark ? 'text-blue-400' : 'text-blue-600') : ticket.status === 'In Progress' ? (isDark ? 'text-yellow-400' : 'text-yellow-600') : (isDark ? 'text-green-400' : 'text-green-600');
                        const statusIcon = ticket.status === 'Open' ? 'fa-circle-open' : ticket.status === 'In Progress' ? 'fa-hourglass-half' : 'fa-check-circle';
                        
                        const cardBg = isDark ? 'bg-white/10 backdrop-blur-md border border-white/20' : 'bg-white border border-gray-200 shadow-md';
                        const iconBg = isDark ? 'bg-white/20' : 'bg-gray-100';
                        const iconColor = isDark ? 'text-white' : 'text-gray-600';
                        const titleColor = isDark ? 'text-white' : 'text-gray-900';
                        const subtitleColor = isDark ? 'text-white/70' : 'text-gray-500';
                        const bodyColor = isDark ? 'text-white/80' : 'text-gray-700';
                        const labelColor = isDark ? 'text-white/70' : 'text-gray-500';
                        const valueColor = isDark ? 'text-white' : 'text-gray-900';
                        const buttonBg = isDark ? 'bg-white/20 hover:bg-white/30 text-white' : 'bg-gray-100 hover:bg-gray-200 text-gray-700';

                        return `
                        <div class="ticket-card ${cardBg} rounded-xl p-6 mb-3 border-l-4 ${ticket.priority === 'P1' ? 'border-l-red-500' : ticket.priority === 'P2' ? 'border-l-orange-500' : ticket.priority === 'P3' ? 'border-l-blue-500' : 'border-l-gray-500'}">
                            <!-- Header: ID and Status -->
                            <div class="flex items-center justify-between mb-3">
                                <div class="flex items-center gap-3 flex-1">
                                    <div class="w-10 h-10 ${iconBg} rounded-lg flex items-center justify-center flex-shrink-0">
                                        <i class="fas fa-ticket-alt ${iconColor}"></i>
                                    </div>
                                    <div class="min-w-0">
                                        <h3 class="${titleColor} font-bold text-lg break-words">${ticket.id}</h3>
                                        <p class="${subtitleColor} text-xs">${ticket.category || 'Request'} • Created ${new Date(ticket.timestamp).toLocaleDateString()}</p>
                                    </div>
                                </div>
                                <div class="flex items-center gap-2 ml-2">
                                    <span class="priority-badge ${priorityClass}">${ticket.priority}</span>
                                    <span class="px-2 py-1 rounded-full text-xs font-medium ${statusColor} ${isDark ? 'bg-white/20' : 'bg-gray-100'} whitespace-nowrap"><i class="fas ${statusIcon} mr-1"></i>${ticket.status}</span>
                                </div>
                            </div>

                            <!-- Requester and Details -->
                            <div class="grid grid-cols-1 md:grid-cols-3 gap-3 mb-3 text-sm">
                                <div>
                                    <p class="${labelColor}">Requester</p>
                                    <p class="${valueColor} font-medium">${ticket.name}</p>
                                    <p class="${subtitleColor} text-xs">${ticket.fromDept || 'Customer'}</p>
                                </div>
                                <div>
                                    <p class="${labelColor}">Assigned To</p>
                                    <p class="${valueColor} font-medium">${ticket.toDept}</p>
                                    <p class="${subtitleColor} text-xs"><i class="fas fa-user-tie mr-1"></i>${ticket.assigned_to || 'Unassigned'}</p>
                                </div>
                                <div>
                                    <p class="${labelColor}">Issue Type</p>
                                    <p class="${valueColor} font-medium">${ticket.issueType}</p>
                                    <p class="${subtitleColor} text-xs"><i class="fas fa-envelope mr-1"></i>${ticket.email}</p>
                                </div>
                            </div>

                            <!-- Description -->
                            <p class="${bodyColor} mb-3 text-sm leading-relaxed">${ticket.description}</p>

                            <!-- SLA and Additional Info -->
                            <div class="flex flex-wrap items-center justify-between text-sm gap-3 pt-3 border-t ${isDark ? 'border-white/10' : 'border-gray-200'}">
                                <div class="flex items-center gap-3">
                                    <div class="sla-timer ${slaClass}">
                                        <i class="fas fa-clock mr-1"></i>
                                        ${sla.status === 'breach' ? '<span class="font-bold">SLA Breached</span>' : sla.status === 'warning' ? `Due in ${formatTimeRemaining(sla.timeLeft)}` : `Due in ${formatTimeRemaining(sla.timeLeft)}`}
                                    </div>
                                    ${ticket.escalated === 'Yes' ? `<span class="${isDark ? 'text-red-400' : 'text-red-600'} font-medium"><i class="fas fa-exclamation-triangle mr-1"></i>Escalated</span>` : ''}
                                </div>
                                <button onclick="showQuickActions('${ticket.id}')" class="${buttonBg} px-3 py-1 rounded-lg transition text-xs cursor-pointer" title="Quick Actions" style="cursor: pointer;">
                                    <i class="fas fa-ellipsis-h"></i>
                                </button>
                            </div>
                        </div>
                    `}).join('');
            } else {
                console.error('Failed to load tickets:', data.message);
                if (container) container.innerHTML = `<div class="${isDark ? 'text-white' : 'text-gray-900'}">Failed to load tickets</div>`;
            }
        })
        .catch(error => {
            console.error('Error loading tickets:', error);
            if (container) container.innerHTML = `<div class="${isDark ? 'text-white' : 'text-gray-900'}">Error loading tickets</div>`;
        });
}

// Update ticket statistics
function updateTicketStats(tickets) {
    const totalEl = document.getElementById('totalTickets');
    const openEl = document.getElementById('openTickets');
    const inProgressEl = document.getElementById('inProgressTickets');
    const closedEl = document.getElementById('closedTickets');
    
    if (!totalEl) return; // Not on tickets page
    
    const total = tickets.length;
    const open = tickets.filter(t => t.status === 'Open').length;
    const inProgress = tickets.filter(t => t.status === 'In Progress').length;
    const closed = tickets.filter(t => t.status === 'Closed').length;

    totalEl.textContent = total;
    openEl.textContent = open;
    inProgressEl.textContent = inProgress;
    closedEl.textContent = closed;
}

// Filter tickets
function filterTickets() {
    const searchTerm = document.getElementById('searchInput').value;
    const statusFilter = document.getElementById('statusFilter').value;
    const priorityFilter = document.getElementById('priorityFilter').value;
    const categoryFilter = document.getElementById('categoryFilter').value;
    displayTickets(searchTerm, statusFilter, priorityFilter, categoryFilter);
}

// Show quick actions modal
function showQuickActions(ticketId) {
    const modal = document.getElementById('quickActionsModal');
    const title = document.getElementById('modalTitle');
    const content = document.getElementById('modalContent');

    title.textContent = `Actions for ${ticketId}`;
    content.innerHTML = `
        <div class="space-y-2">
            <button onclick="updateTicketStatus('${ticketId}', 'In Progress')" class="w-full text-left p-3 bg-blue-500 hover:bg-blue-600 text-white rounded-lg transition">
                <i class="fas fa-play mr-2"></i>Start Working
            </button>
            <button onclick="updateTicketStatus('${ticketId}', 'Closed')" class="w-full text-left p-3 bg-green-500 hover:bg-green-600 text-white rounded-lg transition">
                <i class="fas fa-check mr-2"></i>Close Ticket
            </button>
            <button onclick="escalateTicket('${ticketId}')" class="w-full text-left p-3 bg-red-500 hover:bg-red-600 text-white rounded-lg transition">
                <i class="fas fa-exclamation-triangle mr-2"></i>Escalate
            </button>
            <button onclick="assignTicket('${ticketId}')" class="w-full text-left p-3 bg-purple-500 hover:bg-purple-600 text-white rounded-lg transition">
                <i class="fas fa-user mr-2"></i>Reassign
            </button>
        </div>
    `;

    modal.classList.remove('hidden');
}

// Update ticket status
function updateTicketStatus(ticketId, status) {
    updateTicket(ticketId, { status: status });
    document.getElementById('quickActionsModal').classList.add('hidden');
}

// Escalate ticket
function escalateTicket(ticketId) {
    updateTicket(ticketId, { escalated: 'Yes' });
    document.getElementById('quickActionsModal').classList.add('hidden');
}

// Assign ticket
function assignTicket(ticketId) {
    // For now, just log - could be expanded to show department selection
    console.log(`Reassigning ${ticketId}`);
    document.getElementById('quickActionsModal').classList.add('hidden');
}

// Function to log audit
function logAudit(action, ticketId, user) {
    const logs = JSON.parse(localStorage.getItem('auditLogs') || '[]');
    logs.push({
        timestamp: new Date().toISOString(),
        action,
        ticketId,
        user
    });
    localStorage.setItem('auditLogs', JSON.stringify(logs));
}

// Check SLA compliance for tickets
function checkSLA() {
    try {
        const tickets = JSON.parse(localStorage.getItem('tickets') || '[]');
        const now = new Date();
        
        tickets.forEach(ticket => {
            if (ticket.status !== 'Resolved' && ticket.status !== 'Closed') {
                const createdDate = new Date(ticket.createdAt);
                const hoursElapsed = (now - createdDate) / (1000 * 60 * 60);
                
                // SLA: 48 hours for response, 5 days for resolution
                if (hoursElapsed > 120) {
                    ticket.slaViolation = 'Overdue - Resolution SLA exceeded';
                } else if (hoursElapsed > 48 && !ticket.respondedAt) {
                    ticket.slaViolation = 'Overdue - Response SLA exceeded';
                } else {
                    ticket.slaViolation = null;
                }
            }
        });
        
        localStorage.setItem('tickets', JSON.stringify(tickets));
    } catch (e) {
        console.warn('[SLA] Error checking SLA:', e.message);
    }
}

// Call checkSLA on load
checkSLA();

// Hide unauthorized navigation links based on RBAC
function hideUnauthorizedNavLinks() {
    const mapping = {
        'index.html': null,
        'submit.html': 'ticketing',
        'tickets.html': 'ticketing',
        'finance.html': 'finance',
        'audit.html': 'audit',
        'reports.html': 'reporting',
        'config.html': 'config',
        'notifications.html': 'audit',
        'users.html': 'users',
        'iam.html': 'iam',
        'pam.html': 'pam',
        'security-incident.html': 'security-incident',
        'vulnerability.html': 'vulnerability',
        'policy-compliance.html': 'policy-compliance',
        'security-dashboard.html': 'security-dashboard',
        'data-integration.html': 'data-integration',
        'data-warehouse.html': 'data-warehouse',
        'analytics-bi.html': 'analytics-bi',
        'data-governance.html': 'data-governance',
        'password-reset.html': 'password-reset'
    };

    const userDept = localStorage.getItem('userDept');

    // First, hide individual links the user shouldn't see
    const sidebar = document.getElementById('sidebar') || document;
    sidebar.querySelectorAll('a[href]').forEach(a => {
        try {
            const href = a.getAttribute('href').split('#')[0].split('?')[0];
            const file = href.split('/').pop();
            if (!file) return;

            // Special handling for users.html: only admin and IT allowed
            if (file === 'users.html') {
                const deptKey = getDeptKey(userDept);
                if (!userDept || (deptKey !== 'admin' && deptKey !== 'IT' && deptKey !== 'IT / ICT')) a.style.display = 'none';
                return;
            }

            const mod = mapping[file];
            if (!mod) return; // no RBAC required

            if (!hasModuleAccess(mod, 'read')) {
                a.style.display = 'none';
            }
        } catch (e) {
            // ignore
        }
    });

    // Then, hide entire nav sections if none of their visible links remain
    document.querySelectorAll('.nav-section').forEach(section => {
        const items = Array.from(section.querySelectorAll('.nav-item'));
        if (items.length === 0) return;
        const anyVisible = items.some(item => {
            // consider element visible if it is in the flow and not explicitly hidden
            const style = window.getComputedStyle(item);
            return style.display !== 'none' && style.visibility !== 'hidden' && item.offsetParent !== null;
        });
        if (!anyVisible) {
            section.style.display = 'none';
        }
    });
}

// Reveal elements annotated with `data-module` only when the user's department has access
function revealAllowedModules() {
    document.querySelectorAll('[data-module]').forEach(el => {
        try {
            const mod = el.getAttribute('data-module');
            if (!mod) return;
            if (hasModuleAccess(mod, 'read')) {
                // remove inline hiding (pages default to hidden via CSS)
                el.style.display = '';
            } else {
                // ensure hidden
                el.style.display = 'none';
            }
        } catch (e) {
            // ignore
        }
    });
}

// Prevent direct access to module pages by redirecting unauthorized users
function enforcePageAccess() {
    const mapping = {
        'finance.html': 'finance',
        'reports.html': 'reporting',
        'audit.html': 'audit',
        'config.html': 'config',
        'tickets.html': 'ticketing',
        'submit.html': 'ticketing',
        'users.html': 'users',
        'iam.html': 'iam',
        'pam.html': 'pam',
        'security-incident.html': 'security-incident',
        'vulnerability.html': 'vulnerability',
        'policy-compliance.html': 'policy-compliance',
        'security-dashboard.html': 'security-dashboard',
        'data-integration.html': 'data-integration',
        'data-warehouse.html': 'data-warehouse',
        'analytics-bi.html': 'analytics-bi',
        'data-governance.html': 'data-governance',
        'password-reset.html': 'password-reset'
    };
    try {
        const href = window.location.pathname.split('/').pop();
        const mod = mapping[href];
        if (mod && !hasModuleAccess(mod, 'read')) {
            window.location.href = 'system.html';
        }
    } catch (e) {
        // ignore
    }
}

// Function to initialize employees data
function initializeEmployees() {
    let employees = JSON.parse(localStorage.getItem('employees') || '[]');
    if (employees.length === 0) {
        // Try to fetch users from backend and populate employees
        try {
            fetch('/api/users').then(r => r.json()).then(data => {
                if (data && data.success && Array.isArray(data.users) && data.users.length > 0) {
                    const fetched = data.users.map(u => {
                        const numId = Number(u.id) || 0;
                        const empId = 'EMP' + String(numId).padStart(3, '0');
                        return {
                            id: empId,
                            name: u.full_name,
                            department: u.department || 'Unknown',
                            email: u.email,
                            leaveBalances: { annual: 25, sick: 10, personal: 5, maternity: 0, paternity: 0 }
                        };
                    });
                    localStorage.setItem('employees', JSON.stringify(fetched));
                    employees = fetched;
                } else {
                    // fallback to built-in list if backend empty
                    employees = getDefaultEmployees();
                    localStorage.setItem('employees', JSON.stringify(employees));
                }
            }).catch(e => {
                console.warn('[EMP] Failed to fetch users from backend, using defaults', e);
                employees = getDefaultEmployees();
                localStorage.setItem('employees', JSON.stringify(employees));
            });
        } catch (e) {
            console.warn('[EMP] Error initializing employees:', e);
            employees = getDefaultEmployees();
            localStorage.setItem('employees', JSON.stringify(employees));
        }
    }


// Default employees fallback (previous hardcoded list)
function getDefaultEmployees() {
    return [
        { id: 'EMP001', name: 'Alice Martin', department: 'Customer Service', email: 'alice.martin@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP002', name: 'Bob Lee', department: 'Customer Service', email: 'bob.lee@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP003', name: 'Cathy Nguyen', department: 'IT', email: 'cathy.nguyen@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP004', name: 'David Kim', department: 'IT', email: 'david.kim@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP005', name: 'Eva Patel', department: 'Finance', email: 'eva.patel@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP006', name: 'Frank O\'Connor', department: 'Finance', email: 'frank.oconnor@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP007', name: 'Grace Liu', department: 'HR', email: 'grace.liu@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP008', name: 'Henry Adams', department: 'HR', email: 'henry.adams@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP009', name: 'Ian Wright', department: 'Support', email: 'ian.wright@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP010', name: 'Jasmine Torres', department: 'Support', email: 'jasmine.torres@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP011', name: 'Kyle Brown', department: 'Operations', email: 'kyle.brown@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP012', name: 'Lena Svensson', department: 'Operations', email: 'lena.svensson@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP013', name: 'Mohamed Ali', department: 'Customer Service', email: 'mohamed.ali@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP014', name: 'Nina Schmidt', department: 'IT', email: 'nina.schmidt@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP015', name: 'Oscar Pérez', department: 'Finance', email: 'oscar.perez@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP016', name: 'Priya Singh', department: 'HR', email: 'priya.singh@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP017', name: 'Quentin Blake', department: 'Support', email: 'quentin.blake@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP018', name: 'Ryan Johnson', department: 'Operations', email: 'ryan.johnson@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP019', name: 'Admin One', department: 'Management', email: 'admin1@maishabank.com', leaveBalances: { annual: 21, sick: 7 } },
        { id: 'EMP020', name: 'Admin Two', department: 'Management', email: 'admin2@maishabank.com', leaveBalances: { annual: 21, sick: 7 } }
    ];
}}

// Initialize employees on page load
initializeEmployees();

document.addEventListener('DOMContentLoaded', function() {
    hideUnauthorizedNavLinks();
    revealAllowedModules();
    enforcePageAccess();

    // Load users on page load
    loadUsers();

    // Logout functionality
    const logoutBtn = document.getElementById('logout');
    if (logoutBtn) {
        logoutBtn.addEventListener('click', function() {
            localStorage.removeItem('userDept');
            window.location.href = 'index.html';
        });
    }
});

// ===== USER MANAGEMENT FUNCTIONS =====

// Load users from server
async function loadUsers() {
    try {
        const response = await fetch('/api/users');
        const data = await response.json();
        
        if (data.success) {
            let users = data.users;
            // ensure legal department and Clive Odame are present
            const emailKey = 'clive.odame@maishabank.com';
            if (!users.some(u => (u.email||'').toLowerCase() === emailKey)) {
                const newUser = { full_name: 'Clive Odame', email: emailKey, username: 'clive.odame', department: 'Legal', role: 'Legal', password: '1234' };
                console.log('🔧 adding default legal user', newUser);
                fetch('/api/users', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(newUser)
                }).then(resp => resp.json()).then(d => {
                    if (d.success) {
                        console.log('✅ Clive Odame created');
                        // refresh list
                        loadUsers();
                    } else {
                        console.warn('could not create Clive', d.message);
                    }
                }).catch(e => console.warn('error creating Clive', e));
            }
            displayUsers(users);
        }
    } catch (error) {
        console.error('[ERROR] Loading users:', error);
    }
}

// Display users in table
function displayUsers(users) {
    const usersList = document.getElementById('usersList');
    if (!usersList) return;

    if (users.length === 0) {
        usersList.innerHTML = '<tr><td colspan="6" class="px-6 py-4 text-center text-gray-500">No users</td></tr>';
        return;
    }

    usersList.innerHTML = users.map(user => `
        <tr>
            <td class="px-6 py-4 text-sm">${user.id}</td>
            <td class="px-6 py-4 text-sm font-medium">${user.full_name}</td>
            <td class="px-6 py-4 text-sm">${user.email}</td>
            <td class="px-6 py-4 text-sm">${user.department}</td>
            <td class="px-6 py-4 text-sm"><span class="px-2 py-1 bg-blue-100 text-blue-800 rounded">${user.role}</span></td>
            <td class="px-6 py-4 text-sm">
                <button onclick="editUser('${user.id}')" class="text-blue-600 hover:text-blue-800 mr-2">Edit</button>
                <button onclick="deleteUser('${user.id}')" class="text-red-600 hover:text-red-800">Delete</button>
            </td>
        </tr>
    `).join('');

    // Update admin dashboard total users if present
    try {
        const totalEl = document.getElementById('totalUsers');
        if (totalEl) totalEl.textContent = users.length;
    } catch (e) {
        // ignore
    }
}

// Show new user form
function showNewUserForm() {
    const form = document.getElementById('newUserForm');
    if (!form) return;
    form.classList.remove('hidden');
    try { form.scrollIntoView({ behavior: 'smooth' }); } catch (e) { /* ignore */ }
}

// Edit user
async function editUser(userId) {
    try {
        const response = await fetch('/api/users');
        const data = await response.json();
        
        if (data.success) {
            const user = data.users.find(u => String(u.id) === String(userId));
            if (user) {
                document.getElementById('userEditId').value = user.id;
                document.getElementById('userFullName').value = user.full_name;
                document.getElementById('userEmailInput').value = user.email;
                document.getElementById('userUsernameInput').value = user.username;
                document.getElementById('userDeptInput').value = user.department;
                document.getElementById('userTypeInput').value = user.role;
                document.getElementById('userPasswordInput').value = '';
                showNewUserForm();
            }
        }
    } catch (error) {
        console.error('[ERROR] Loading user:', error);
    }
}

// Save user
async function saveUser(event) {
    event.preventDefault();
    
    const fullName = document.getElementById('userFullName').value;
    const email = document.getElementById('userEmailInput').value;
    const username = document.getElementById('userUsernameInput').value;
    const department = document.getElementById('userDeptInput').value;
    const role = document.getElementById('userTypeInput').value;
    const password = document.getElementById('userPasswordInput').value;
    const userId = document.getElementById('userEditId').value;
    
    // Generate username from full name if not provided
    const finalUsername = username || fullName.toLowerCase().replace(/\s+/g, '');
    
    try {
        const response = await fetch('/api/users', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                id: userId || undefined,
                full_name: fullName,
                username: finalUsername,
                email: email,
                department: department,
                role: role,
                password: password || '1234'
            })
        });
        
        const data = await response.json();
        
        if (data.success) {
            alert('User saved successfully!');
            hideNewUserForm();
            loadUsers();
        } else {
            alert('Error: ' + data.message);
        }
    } catch (error) {
        console.error('[ERROR] Saving user:', error);
        alert('Failed to save user');
    }
}

// Delete user
async function deleteUser(userId) {
    if (!confirm('Are you sure you want to delete this user?')) {
        return;
    }
    
    try {
        const response = await fetch(`/api/users/${userId}`, {
            method: 'DELETE'
        });
        
        const data = await response.json();
        
        if (data.success) {
            alert('User deleted successfully');
            loadUsers();
        } else {
            alert('Error: ' + data.message);
        }
    } catch (error) {
        console.error('[ERROR] Deleting user:', error);
        alert('Failed to delete user');
    }
}

// Seed users from backend
async function seedUsersFromBackend() {
    if (!confirm('This will load initial users. Continue?')) {
        return;
    }
    
    try {
        const response = await fetch('/api/seed-users', {
            method: 'POST'
        });
        
        const data = await response.json();
        
        if (data.success) {
            alert(data.message);
            loadUsers();
        } else {
            alert('Error: ' + data.message);
        }
    } catch (error) {
        console.error('[ERROR] Seeding users:', error);
        alert('Failed to seed users');
    }
}

// Form submission handler
document.addEventListener('DOMContentLoaded', function() {
    const userForm = document.getElementById('userForm');
    if (userForm) {
        userForm.addEventListener('submit', saveUser);
    }
});