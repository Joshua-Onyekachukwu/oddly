export default function TrackRecordLoading() {
  return (
    <div className="bg-[#F8FAFC] min-h-screen">
      {/* Hero skeleton */}
      <section className="pt-[120px] md:pt-[140px] pb-[48px]">
        <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px] text-center space-y-[16px]">
          <div className="h-[12px] w-[140px] bg-gray-200 rounded-full animate-pulse mx-auto" />
          <div className="h-[40px] md:h-[52px] w-[70%] bg-gray-200 rounded-[8px] animate-pulse mx-auto" />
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

      {/* Chart skeleton */}
      <section className="pb-[48px]">
        <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
          <div className="bg-white rounded-[1.25rem] p-[28px] border border-gray-100 animate-pulse">
            <div className="h-[16px] w-[200px] bg-gray-100 rounded-full mb-[20px]" />
            <div className="h-[140px] bg-gray-50 rounded-[8px]" />
          </div>
        </div>
      </section>

      {/* Table skeleton */}
      <section className="pb-[80px]">
        <div className="container sm:max-w-[540px] md:max-w-[720px] lg:max-w-[960px] xl:max-w-[1200px] mx-auto px-[16px]">
          <div className="bg-white rounded-[1.25rem] border border-gray-100 animate-pulse">
            <div className="p-[28px] border-b border-gray-100">
              <div className="h-[16px] w-[180px] bg-gray-100 rounded-full" />
            </div>
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="px-[28px] py-[14px] border-b border-gray-50 flex gap-[24px]">
                <div className="h-[14px] w-[120px] bg-gray-100 rounded-full" />
                <div className="h-[14px] w-[60px] bg-gray-50 rounded-full ml-auto" />
                <div className="h-[14px] w-[60px] bg-gray-50 rounded-full" />
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
