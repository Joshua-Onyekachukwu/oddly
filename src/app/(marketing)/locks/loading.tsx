export default function LocksLoading() {
  return (
    <div className="bg-[#F8FAFC] min-h-screen">
      {/* Hero skeleton */}
      <section className="pt-[120px] md:pt-[140px] pb-[48px]">
        <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px] text-center space-y-[16px]">
          <div className="h-[12px] w-[160px] bg-gray-200 rounded-full animate-pulse mx-auto" />
          <div className="h-[40px] md:h-[52px] w-[60%] bg-gray-200 rounded-[8px] animate-pulse mx-auto" />
          <div className="h-[16px] w-[50%] bg-gray-200/70 rounded-full animate-pulse mx-auto" />
        </div>
      </section>

      {/* Stats skeleton */}
      <section className="pb-[48px]">
        <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-[12px]">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="bg-white rounded-[14px] p-[18px] border border-gray-100 animate-pulse">
                <div className="h-[10px] w-[80px] bg-gray-100 rounded-full mb-[10px]" />
                <div className="h-[26px] w-[70px] bg-gray-100 rounded-[6px]" />
                <div className="h-[10px] w-[110px] bg-gray-50 rounded-full mt-[10px]" />
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Tier cards skeleton */}
      <section className="pb-[48px]">
        <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-[12px]">
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="bg-white rounded-[1.25rem] p-[24px] border border-gray-100 animate-pulse">
                <div className="flex gap-[10px] mb-[14px]">
                  <div className="w-[34px] h-[34px] bg-gray-100 rounded-[10px]" />
                  <div className="flex-1 space-y-[8px]">
                    <div className="h-[14px] w-[55%] bg-gray-100 rounded-full" />
                    <div className="h-[10px] w-[35%] bg-gray-50 rounded-full" />
                  </div>
                </div>
                <div className="h-[40px] w-[45%] bg-gray-100 rounded-[8px]" />
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Picks skeleton */}
      <section className="pb-[80px]">
        <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
          <div className="bg-white rounded-[1.25rem] border border-gray-100 animate-pulse">
            <div className="p-[28px] border-b border-gray-100">
              <div className="h-[16px] w-[220px] bg-gray-100 rounded-full" />
            </div>
            {[0, 1, 2, 3].map((i) => (
              <div key={i} className="px-[28px] py-[14px] border-b border-gray-50 flex gap-[16px] items-center">
                <div className="h-[12px] w-[80px] bg-gray-100 rounded-full" />
                <div className="h-[13px] flex-1 bg-gray-50 rounded-full" />
                <div className="h-[20px] w-[34px] bg-gray-100 rounded-[8px]" />
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
