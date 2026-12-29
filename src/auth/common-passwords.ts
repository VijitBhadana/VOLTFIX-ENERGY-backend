// Passwords of 8+ characters that top public breach lists (and common Indian variants). Lower case.
// Not exhaustive: it stops the guesses attackers try first. Rate limits and lockouts cover the rest.
export const COMMON_PASSWORDS = new Set(
  `
password password1 password12 password123 password1234 password@123 password@1 passw0rd p@ssw0rd p@ssword
p@ssword1 p@ssword123 pass@123 pass@1234 password! password!! passwords mypassword newpassword
12345678 123456789 1234567890 0123456789 987654321 9876543210 11111111 00000000 12341234 12121212
11223344 1q2w3e4r 1q2w3e4r5t 1qaz2wsx qwerty123 qwerty1234 qwertyuiop qwerty@123 q1w2e3r4 asdfghjkl
asdf1234 zxcvbnm123 iloveyou iloveyou1 iloveyou2 iloveu123 sunshine sunshine1 princess princess1 football
football1 baseball cricket123 cricket@123 superman batman123 starwars whatever trustno1 letmein123
welcome1 welcome123 welcome@123 admin123 admin@123 administrator changeme changeme1 default1 secret123
monkey123 dragon123 master123 shadow123 michael1 jennifer computer internet abc12345 abcd1234 abcd@1234
aa123456 a1b2c3d4 qazwsxedc zaq12wsx 123qweasd 1234qwer qwer1234 test1234 testing123 guest123
india123 india@123 bharat123 hindustan jaihind123 jaishreeram jaimatadi jaimatadi1 krishna123 ganesh123
mahadev123 omnamahshivaya sairam123 hanuman123 rahul123 priya123 sachin123 mumbai123 delhi123
voltfix voltfix123 voltfix@123 voltfixenergy
`
    .split(/\s+/)
    .filter(Boolean),
);
