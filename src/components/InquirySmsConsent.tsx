export default function InquirySmsConsent({ className = '' }: { className?: string }) {
  return (
    <div className={className}>
      <label className="flex items-start gap-3">
        <input name="inquirySmsConsent" type="checkbox" value="yes" className="mt-1 accent-vortex-red" />
        <span>
          Text me about this inquiry and related trial scheduling. I’m 18 or older and this is my mobile number.
          Message frequency varies. Msg &amp; data rates may apply. Reply HELP for help or CANCEL or STOP to opt out.
        </span>
      </label>
      <p className="mt-1">
        SMS is optional.{' '}
        <a href="/terms-of-service#inquiry-texts" target="_blank" rel="noreferrer" className="underline">SMS terms</a>
        {' · '}
        <a href="/privacy-policy#sms-privacy" target="_blank" rel="noreferrer" className="underline">Privacy policy</a>
      </p>
    </div>
  )
}
