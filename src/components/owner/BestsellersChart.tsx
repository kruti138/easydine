import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

export default function BestsellersChart({ data }: { data: Array<{ item_name: string; revenue: number }> }) {
  return (
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 8, right: 8, left: -12, bottom: 4 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="#E5E7EB" vertical={false} />
        <XAxis
          dataKey="item_name"
          stroke="#686B78"
          tick={{ fill: '#686B78', fontSize: 11 }}
          tickLine={false}
          axisLine={{ stroke: '#E5E7EB' }}
          tickFormatter={(v) => String(v).slice(0, 14)}
        />
        <YAxis
          stroke="#686B78"
          tick={{ fill: '#686B78', fontSize: 11 }}
          tickLine={false}
          axisLine={false}
        />
        <Tooltip
          cursor={{ fill: '#FFF3E8' }}
          contentStyle={{
            backgroundColor: '#FFFFFF',
            borderColor: '#E5E7EB',
            borderRadius: '12px',
            color: '#202124',
            fontSize: 12,
            boxShadow: '0 8px 24px rgba(32,33,36,0.08)',
          }}
        />
        <Bar dataKey="revenue" fill="#FC8019" radius={[8, 8, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}
