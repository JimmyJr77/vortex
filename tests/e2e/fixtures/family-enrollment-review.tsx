import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import FamilyEnrollmentReview from '../../../src/components/member/FamilyEnrollmentReview'
import NewBillingEnrollmentModal from '../../../src/components/customerBilling/NewBillingEnrollmentModal'
import FamilyEnrollmentRequests from '../../../src/components/newAdmin/FamilyEnrollmentRequests'
import '../../../src/index.css'

function Fixture() {
  const [message, setMessage] = useState('')
  const [revision, setRevision] = useState(0)
  const params = new URLSearchParams(window.location.search)
  if (message) return <p role="status">{message}</p>
  if (params.has('staff')) return <NewBillingEnrollmentModal members={[{ id: 3, name: 'Child Parent' }]} initialMemberId={3} onClose={() => setMessage('Closed')}
    onCreated={setMessage} onPrepare={async selection => {
      const response = await fetch('/api/admin/new-admin/families/1/enrollment-requests', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selection }) })
      if (!response.ok) throw new Error('Unable to prepare enrollment.')
    }} />
  if (params.has('payer')) return <FamilyEnrollmentRequests familyId={1} access={{ isMasterAdmin: true, permissions: [] }} revision={revision} onChanged={() => setRevision(value => value + 1)} />
  return <FamilyEnrollmentReview token="fixture-parent-token" />
}
createRoot(document.getElementById('root')!).render(<main className="mx-auto max-w-4xl"><Fixture /></main>)
